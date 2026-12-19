// Thread notice groups (K2 Design, thread-notice-groups): what folds, what
// breaks a run, and the group row's words.
import { describe, expect, it } from "vitest";
import {
  actorFromWords,
  foldFamily,
  foldNotices,
  groupAriaLabel,
  groupSpans,
  groupWords,
  mentionsViewer,
  noticeActor,
  noticeFamily,
  noticeSubject,
  snapPast,
  snapRange,
  subjectFromWords,
  type FoldItem,
} from "./noticeGroups";
import { parseNoticeActor, parseSystemNotice, type SystemNotice } from "./systemNotice";

const AGENT_WORDS = "this workspace's agent";

const note = (code: string, text: string, extra: Partial<SystemNotice> = {}): SystemNotice => ({
  kind: "info",
  code,
  text,
  actions: [],
  ...extra,
});

/** A job change as the daemon words it (straight apostrophe). */
const job = (verb: "added" | "changed" | "removed", name: string, actor = AGENT_WORDS, extra: Partial<SystemNotice> = {}) =>
  note(
    `job.${verb}`,
    verb === "removed"
      ? `job **${name}** removed by ${actor}.`
      : `job **${name}** ${verb} by ${actor}: every hour, runs \`scripts/${name}.sh\` (timeout 10m). It runs unattended with only the secrets granted to job:${name}. \`k2 job disable ${name}\` stops it.`,
    extra
  );

const kinds = (items: FoldItem[]) =>
  items.map((it) => (it.kind === "group" ? `G${it.start}-${it.end}` : it.kind === "notice" ? `n${it.index}` : `m${it.index}`));

describe("what folds", () => {
  it("two in a row stay as they are; three fold", () => {
    expect(kinds(foldNotices([job("added", "a"), job("added", "b")], []))).toEqual(["n0", "n1"]);
    expect(kinds(foldNotices([job("added", "a"), job("added", "b"), job("added", "c")], []))).toEqual(["G0-3"]);
  });

  it("job added, edited and removed are one family; the actor doesn't split a run", () => {
    const run = [job("added", "a"), job("changed", "b", "pat"), job("removed", "c", "Owner")];
    expect(kinds(foldNotices(run, []))).toEqual(["G0-3"]);
  });

  it("a person's or agent's message between notices breaks the run", () => {
    const items = [job("added", "a"), job("added", "b"), null, job("added", "c"), job("added", "d")];
    expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "m2", "n3", "n4"]);
  });

  it("a failure breaks the run, even posted as info", () => {
    for (const code of ["reminder.missed", "reminder.undeliverable", "sidecar.land_conflict", "doc.conflict", "job.run.failed", "job.failed"]) {
      const items = [job("added", "a"), job("added", "b"), note(code, "**x** went wrong."), job("added", "c")];
      expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "n2", "n3"]);
    }
  });

  it("a kind this app doesn't know, or none, never folds, whatever its code", () => {
    for (const kind of ["error", "security", "INFO", "", undefined, null, 7]) {
      const parsed = [1, 2, 3].map((i) =>
        parseSystemNotice({
          id: `n${i}`,
          from: "k2",
          author: { kind: "system", login: "k2" },
          body: `K2: job **job-${i}** added by Owner.`,
          systemNotice: { kind, code: "job.added" },
        })
      );
      expect(parsed[0]?.kind).toBe("info");
      expect(kinds(foldNotices(parsed, [])), String(kind)).toEqual(["n0", "n1", "n2"]);
    }
  });

  it("a security notice breaks the run, even posted as info", () => {
    for (const code of ["vault.granted", "secrets.paused", "access.changed", "role.changed", "app.test_guest_added", "app.voice_record_granted"]) {
      const items = [job("added", "a"), job("added", "b"), note(code, "**OVH_API_KEY** granted."), job("added", "c")];
      expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "n2", "n3"]);
    }
  });

  it("a notice with actions breaks the run", () => {
    const withButton = job("added", "b", AGENT_WORDS, {
      actions: [{ id: "resend", label: "Send again", call: { kind: "post", route: "thread/resend", body: {} }, done: null }],
    });
    expect(kinds(foldNotices([job("added", "a"), withButton, job("added", "c"), job("added", "d")], []))).toEqual([
      "n0",
      "n1",
      "n2",
      "n3",
    ]);
  });

  it("a kind other than info breaks the run", () => {
    for (const kind of ["delivery", "action"] as const) {
      const items = [job("added", "a"), job("added", "b"), job("added", "x", AGENT_WORDS, { kind }), job("added", "c"), job("added", "d")];
      expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    }
  });

  it("an unknown code never folds, and breaks the run", () => {
    const items = [job("added", "a"), job("added", "b"), note("ci.monitor", "**main** checks."), note("ci.monitor", "**dev** checks."), note("ci.monitor", "**x** checks."), job("added", "c")];
    expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "n2", "n3", "n4", "n5"]);
    expect(noticeFamily("ci.monitor")).toBeNull();
    expect(noticeFamily("")).toBeNull();
  });

  it("different families don't fold together", () => {
    const ran = (name: string) => note("job.ran", `job **${name}** ran: finished in 12s.`);
    const items = [job("added", "a"), job("added", "b"), ran("c"), ran("d"), ran("e")];
    expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "G2-5"]);
  });

  it("the family table", () => {
    expect(noticeFamily("job.added")).toBe("job");
    expect(noticeFamily("job.changed")).toBe("job");
    expect(noticeFamily("job.removed")).toBe("job");
    expect(noticeFamily("job.ran")).toBe("job-ran");
    expect(noticeFamily("heartbeat.changed.schedule")).toBe("heartbeat");
    expect(noticeFamily("heartbeat.changed.enabled")).toBe("heartbeat");
    // Whole codes only, never their beginning.
    for (const c of ["heartbeat.changed", "heartbeat.changed.command", "heartbeat.changed.schedule.x", "job", "job.", "JOB.ADDED", "toString", ""]) {
      expect(noticeFamily(c), c).toBeNull();
    }
    expect(noticeFamily("reminder.set")).toBe("reminder");
    expect(noticeFamily("reminder.fired")).toBe("reminder");
    expect(noticeFamily("sidecar.landed")).toBe("sidecar");
    expect(noticeFamily("sidecar.retired")).toBe("sidecar");
    expect(noticeFamily("heartbeat.auto_disabled")).toBeNull();
    expect(noticeFamily("job.added.extra")).toBeNull();
    // K2's codes (0.46.19): the summary folds; secrets and grants never do;
    // there's no job.edited code (unknown → never folds).
    expect(noticeFamily("job.changes_summary")).toBe("job");
    expect(noticeFamily("job.secrets_paused")).toBeNull();
    expect(noticeFamily("job.grant_added")).toBeNull();
    expect(noticeFamily("job.edited")).toBeNull();
    expect(noticeFamily("heartbeat.when.renamed")).toBeNull();
    // And named on the never-fold list, so no later family can pull them in.
    for (const c of ["job.secrets_paused", "job.grant_added", "heartbeat.when.renamed"]) {
      expect(foldFamily(note(c, "job **x** whatever by this workspace's agent."), []), c).toBeNull();
    }
  });

  it("an edit that pauses secrets: job.changed folds, its job.secrets_paused breaks the run", () => {
    const paused = note("job.secrets_paused", "job **b** secrets paused by K2.", {
      actor: { kind: "system", login: "k2" },
    } as Partial<SystemNotice>);
    const items = [job("added", "a"), job("changed", "b"), paused, job("added", "c"), job("added", "d"), job("added", "e")];
    expect(kinds(foldNotices(items, []))).toEqual(["n0", "n1", "n2", "G3-6"]);
  });

  it("the 30-minute summary line folds with other job changes; any group with one reads 'job changes'", () => {
    const summary = (name: string) =>
      note("job.changes_summary", `job **${name}** changed 8 times since 07:02 by this workspace's agent; now runs \`x\`.`);
    const items = [summary("a"), summary("b"), job("changed", "c")];
    expect(kinds(foldNotices(items, []))).toEqual(["G0-3"]);
    expect(groupWords("job", items).text).toMatch(/^3 job changes/);
    // Only job.changed: "N jobs changed".
    expect(groupWords("job", [job("changed", "a"), job("changed", "b"), job("changed", "c")]).text).toMatch(/^3 jobs changed/);
  });

  it("a notice with nothing to name it by stands alone", () => {
    const bare = note("job.added", "a job was added.");
    expect(kinds(foldNotices([job("added", "a"), bare, job("added", "b"), job("added", "c")], []))).toEqual([
      "n0",
      "n1",
      "n2",
      "n3",
    ]);
  });
});

describe("the mention rule", () => {
  it("a notice that names the viewer (a whole word) never folds", () => {
    const mention = job("added", "b", AGENT_WORDS, {
      text: "job **b** added by this workspace's agent: it mails pat the report every hour.",
    });
    const items = [job("added", "a"), mention, job("added", "c"), job("added", "d")];
    expect(kinds(foldNotices(items, ["pat"]))).toEqual(["n0", "n1", "n2", "n3"]);
    // Someone else viewing: it folds.
    expect(kinds(foldNotices(items, ["sam"]))).toEqual(["G0-4"]);
  });

  it("case and @ don't matter; a longer word, a path or a job name isn't the viewer", () => {
    expect(mentionsViewer(note("job.added", "job **x** added: tell @Pat."), ["pat"])).toBe(true);
    expect(mentionsViewer(note("job.added", "job **x** added: for Pat Lee."), ["Pat Lee"])).toBe(true);
    expect(mentionsViewer(note("job.added", "job **pat-backup** added: runs `scripts/pat.sh`."), ["pat"])).toBe(false);
    expect(mentionsViewer(note("job.added", "job **x** added: patterns, job:pat."), ["pat"])).toBe(false);
    expect(mentionsViewer(note("job.added", "job **x** added."), [])).toBe(false);
  });

  it("making the change isn't a mention", () => {
    const mine = [job("added", "a", "pat"), job("added", "b", "pat"), job("removed", "c", "pat")];
    expect(kinds(foldNotices(mine, ["pat"]))).toEqual(["G0-3"]);
  });

  it("the viewer's own changes fold in every wording: the actor field says it was them", () => {
    const pat = { actor: { kind: "user", login: "pat" } };
    const summary = (name: string) =>
      note("job.changes_summary", `job **${name}** changed 4 more times by pat since 14:05; now every hour, runs \`x\`.`, pat);
    expect(mentionsViewer(summary("a"), ["pat"])).toBe(false);
    expect(kinds(foldNotices([summary("a"), summary("b"), summary("c")], ["pat"]))).toEqual(["G0-3"]);
    // The same words while the field names nobody, or someone else: a mention.
    expect(mentionsViewer(note("job.changes_summary", summary("a").text), ["pat"])).toBe(true);
    expect(mentionsViewer({ ...summary("a"), actor: { kind: "user", login: "sam" } }, ["pat"])).toBe(true);
  });

  it("named beside 'by <you>', the viewer's own change never folds", () => {
    const pat = { actor: { kind: "user", login: "pat" } };
    for (const text of ["job **x** changed by pat: tells @pat when it fails.", "job **x** changed by pat: pat reviews it.", "job **x** changed: tells pat."]) {
      const named = note("job.changed", text, pat);
      expect(mentionsViewer(named, ["pat"]), text).toBe(true);
      expect(kinds(foldNotices([job("added", "a", "pat", pat), job("added", "b", "pat", pat), named], ["pat"])), text).toEqual(["n0", "n1", "n2"]);
    }
  });

  it("the word Owner names nobody", () => {
    expect(mentionsViewer(note("job.added", "job **x** added: ask the Owner."), ["owner"])).toBe(false);
  });
});

describe("subject and actor", () => {
  it("from the fields when the daemon sends them", () => {
    const n = job("added", "in-words", AGENT_WORDS, { subject: "collect-ovh", actor: { kind: "agent", login: "pricing" } });
    expect(noticeSubject(n)).toBe("collect-ovh");
    expect(noticeActor(n)).toEqual({ key: "agent:pricing", words: "this workspace’s agent" });
  });

  it("the field decides who, even when the words read alike", () => {
    const a = job("added", "a", AGENT_WORDS, { actor: { kind: "agent", login: "pricing" } });
    const b = job("added", "b", AGENT_WORDS, { actor: { kind: "agent", login: "billing" } });
    const c = job("added", "c", AGENT_WORDS, { actor: { kind: "agent", login: "pricing" } });
    expect(groupWords("job", [a, b, c]).by).toBeNull();
    expect(groupWords("job", [a, c, a]).by).toBe("this workspace’s agent");
  });

  it("K2 Design's actor words from the field", () => {
    const w = (actor: { kind: string; login: string; name?: string }, text = "job **x** added.") =>
      noticeActor(note("job.added", text, { actor }))?.words;
    expect(w({ kind: "owner", login: "owner" })).toBe("Owner");
    expect(w({ kind: "owner", login: "owner", name: "Rae" })).toBe("Owner");
    expect(w({ kind: "user", login: "pat", name: "Pat Lee" })).toBe("pat");
    // This workspace's own agent (the daemon's words say so) vs any other agent.
    expect(w({ kind: "agent", login: "pricing" }, "job **x** added by this workspace's agent: every hour")).toBe("this workspace’s agent");
    expect(w({ kind: "agent", login: "billing" }, "job **x** added by billing: every hour")).toBe("billing");
    expect(w({ kind: "agent", login: "billing" })).toBe("billing");
  });

  it("from the words on older servers: the first bold, and 'by …' after it", () => {
    expect(subjectFromWords("job **collect-ovh** added by this workspace's agent: every 15 minutes")).toBe("collect-ovh");
    expect(actorFromWords("job **collect-ovh** added by this workspace's agent: every 15 minutes")).toBe("this workspace’s agent");
    expect(actorFromWords("job **nightly-backup** removed by pat.")).toBe("pat");
    expect(actorFromWords("job **x** edited by Owner. It runs")).toBe("Owner");
    expect(actorFromWords("job **x** ran: finished in 12s.")).toBeNull();
    expect(actorFromWords("no bold by anyone.")).toBeNull();
    expect(subjectFromWords("no bold here")).toBeNull();
  });

  it("straight and curly apostrophes are the same actor", () => {
    const straight = job("added", "a", "this workspace's agent");
    const curly = job("added", "b", "this workspace’s agent");
    expect(noticeActor(straight)).toEqual(noticeActor(curly));
    expect(groupWords("job", [straight, curly, straight]).by).toBe("this workspace’s agent");
  });

  it("the parser keeps subject and actor (both actor forms), and nothing when absent", () => {
    const doc = (systemNotice: Record<string, unknown>) => ({
      kind: "text",
      body: "K2: job **a** added by pat.",
      author: { kind: "system", login: "k2" },
      systemNotice,
    });
    const withFields = parseSystemNotice(doc({ kind: "info", code: "job.added", subject: " a ", actor: { kind: "user", login: "pat" } }));
    expect(withFields?.subject).toBe("a");
    expect(withFields?.actor).toEqual({ kind: "user", login: "pat" });
    const old = parseSystemNotice(doc({ kind: "info", code: "job.added" }));
    expect(old).not.toHaveProperty("subject");
    expect(old).not.toHaveProperty("actor");
    expect(parseNoticeActor("agent:pricing")).toEqual({ kind: "agent", login: "pricing" });
    expect(parseNoticeActor("login:pat")).toEqual({ kind: "user", login: "pat" });
    expect(parseNoticeActor("owner")).toEqual({ kind: "owner", login: "owner" });
    expect(parseNoticeActor("agent:")).toBeNull();
    expect(parseNoticeActor("")).toBeNull();
    expect(parseNoticeActor(7)).toBeNull();
  });
});

describe("the words", () => {
  it("same verb names it; mixed verbs say job changes", () => {
    const same = [job("added", "a"), job("added", "b"), job("added", "c"), job("added", "d")];
    expect(groupWords("job", same).text).toBe("4 jobs added by this workspace’s agent: a, b, c and d");
    expect(groupWords("job", [job("removed", "a"), job("removed", "b"), job("removed", "c")]).text).toBe(
      "3 jobs removed by this workspace’s agent: a, b and c"
    );
    const mixed = [job("added", "a"), job("added", "b"), job("added", "c"), job("changed", "d")];
    const w = groupWords("job", mixed);
    expect(w.count).toBe("4 job changes");
    expect(w.text).toBe("4 job changes by this workspace’s agent: a, b, c and d");
  });

  it("exactly four: all four named; five or more: three, then 'and N more'", () => {
    const four = ["a", "b", "c", "d"].map((x) => job("added", x));
    expect(groupWords("job", four)).toMatchObject({ names: ["a", "b", "c", "d"], more: 0 });
    const five = ["a", "b", "c", "d", "e"].map((x) => job("added", x));
    const w = groupWords("job", five);
    expect(w).toMatchObject({ names: ["a", "b", "c"], more: 2 });
    expect(w.text).toBe("5 jobs added by this workspace’s agent: a, b, c and 2 more");
  });

  it("actors differ (or one is unknown): no 'by'", () => {
    const differ = [job("added", "a"), job("added", "b", "pat"), job("added", "c")];
    expect(groupWords("job", differ).by).toBeNull();
    expect(groupWords("job", differ).text).toBe("3 jobs added: a, b and c");
    const unknown = [job("added", "a"), note("job.added", "job **b** added."), job("added", "c")];
    expect(groupWords("job", unknown).by).toBeNull();
  });

  it("jobs ran never say by; other families' words", () => {
    const ran = ["a", "b", "c"].map((x) => note("job.ran", `job **${x}** ran by pat: finished.`));
    expect(groupWords("job-ran", ran).text).toBe("3 jobs ran: a, b and c");
    // K2 Design's one family table: reminders set and fired are one family.
    const fired = (x: string) => note("reminder.fired", `reminder **${x}** fired.`);
    const set = (x: string) => note("reminder.set", `reminder **${x}** set.`);
    expect(groupWords("reminder", ["a", "b", "c"].map(fired)).text).toBe("3 reminders fired: a, b and c");
    expect(groupWords("reminder", ["a", "b", "c"].map(set)).count).toBe("3 reminders set");
    expect(groupWords("reminder", [set("a"), fired("b"), set("c")]).count).toBe("3 reminder updates");
    expect(kinds(foldNotices([set("a"), fired("b"), set("c")], []))).toEqual(["G0-3"]);
    expect(groupWords("sidecar", [note("sidecar.landed", "**a** landed."), note("sidecar.retired", "**b** retired."), note("sidecar.landed", "**c** landed.")]).count).toBe(
      "3 sidecar changes"
    );
  });

  it("each name once (a daemon summary line for the same job)", () => {
    const w = groupWords("job", [job("changed", "a"), job("changed", "b"), job("changed", "a")]);
    expect(w.names).toEqual(["a", "b"]);
    expect(w.text).toBe("3 jobs changed by this workspace’s agent: a and b");
  });

  it("the spoken label", () => {
    const w = groupWords("job", [job("added", "a"), job("added", "b"), job("changed", "c"), job("added", "d")]);
    expect(groupAriaLabel(w, false, false)).toBe("4 job changes by this workspace’s agent. Show them.");
    expect(groupAriaLabel(w, true, false)).toBe("4 job changes by this workspace’s agent. Hide them.");
    expect(groupAriaLabel(w, false, true)).toBe("4 job changes by this workspace’s agent, new. Show them.");
  });
});

describe("the window never splits a group", () => {
  // m0 g[1,5) m5 m6 g[7,10)
  const items = [null, job("added", "a"), job("added", "b"), job("added", "c"), job("added", "d"), null, null, job("added", "e"), job("added", "f"), job("added", "g")];
  const spans = groupSpans(foldNotices(items, []));

  it("groups over the whole loaded list", () => {
    expect(spans).toEqual([
      { start: 1, end: 5 },
      { start: 7, end: 10 },
    ]);
  });

  it("an edge inside a group widens to take it whole", () => {
    expect(snapRange(3, 8, spans)).toEqual({ lo: 1, hi: 10 });
    expect(snapRange(1, 5, spans)).toEqual({ lo: 1, hi: 5 });
    expect(snapRange(5, 7, spans)).toEqual({ lo: 5, hi: 7 });
    expect(snapRange(0, 10, spans)).toEqual({ lo: 0, hi: 10 });
  });

  it("a trim's top moves past the group it would cut", () => {
    expect(snapPast(2, spans)).toBe(5);
    expect(snapPast(1, spans)).toBe(1);
    expect(snapPast(6, spans)).toBe(6);
  });
});
