//! What the shell tells the page about the keyboard and the app, platform-
//! free (tested on the host). The page (src/lib/useViewportHeight.ts) hears
//! the keyboard's own events too, but iOS can drop, merge or reorder those
//! around a trip away from the app; this is the state as it is now, so the
//! page can compare what it draws with what is true.

/// How much of the web view the keyboard covers now (px); None = the
/// shell can't tell. `up`: its last event said it is up. `guide`, `host`:
/// the two live readings (keyboardLayoutGuide, the keyboard's host view),
/// None when there is no reading. "Nothing covered" needs more than one
/// reading when the last event says otherwise: the page lowers the message
/// box on it.
pub fn overlap_now(up: bool, guide: Option<f64>, host: Option<f64>) -> Option<f64> {
    let known = |v: Option<f64>| v.filter(|x| x.is_finite()).map(|x| x.max(0.0));
    match (known(guide), known(host)) {
        (Some(g), Some(h)) => Some(g.max(h)),
        (Some(x), None) | (None, Some(x)) if x > 0.0 || !up => Some(x),
        (None, None) if !up => Some(0.0),
        _ => None,
    }
}

/// The call that hands it over. `why`: leaving, active, settled, shown,
/// hidden. A page without the hook (still loading) does nothing.
pub fn ping_js(why: &str, active: bool, overlap: Option<f64>, held: bool) -> String {
    let overlap = match overlap {
        Some(v) if v.is_finite() => format!("{:.1}", v),
        _ => "null".to_string(),
    };
    format!(
        "window.__k2ViewportPing && window.__k2ViewportPing({{why:\"{}\",active:{},overlap:{},held:{}}});",
        why, active, overlap, held
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_readings_take_the_larger() {
        assert_eq!(overlap_now(true, Some(336.0), Some(0.0)), Some(336.0));
        assert_eq!(overlap_now(true, Some(0.0), Some(0.0)), Some(0.0));
        assert_eq!(overlap_now(false, Some(0.0), Some(336.0)), Some(336.0));
    }

    #[test]
    fn one_reading_of_nothing_is_not_enough_while_the_keyboard_should_be_up() {
        assert_eq!(overlap_now(true, None, Some(0.0)), None);
        assert_eq!(overlap_now(true, None, Some(336.0)), Some(336.0));
        assert_eq!(overlap_now(false, None, Some(0.0)), Some(0.0));
    }

    #[test]
    fn no_reading_goes_by_the_last_event() {
        assert_eq!(overlap_now(true, None, None), None);
        assert_eq!(overlap_now(false, None, None), Some(0.0));
        assert_eq!(overlap_now(false, Some(f64::NAN), None), Some(0.0));
    }

    #[test]
    fn the_call_is_plain_js() {
        assert_eq!(
            ping_js("active", true, Some(336.04), false),
            "window.__k2ViewportPing && window.__k2ViewportPing({why:\"active\",active:true,overlap:336.0,held:false});"
        );
        assert!(ping_js("settled", true, None, false).contains("overlap:null"));
    }
}
