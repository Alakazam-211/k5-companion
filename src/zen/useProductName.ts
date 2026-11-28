import { useEffect, useState } from "react";
import { onBootInfo, type ServerScope } from "../api/scope";
import { productNameOf } from "../lib/serverBrand";

/** `scope`'s server's product name (lib/serverBrand), re-rendering when
 *  that server's `/boot-status` answers with a new one. "K2" with no
 *  server or before it says. */
export function useProductName(scope: ServerScope | null | undefined): string {
  const [name, setName] = useState(() => productNameOf(scope));
  const id = scope?.id ?? "";
  useEffect(() => {
    setName(productNameOf(scope));
    if (!id || typeof onBootInfo !== "function") return;
    return onBootInfo((serverId) => {
      if (serverId === id) setName(productNameOf(scope));
    });
  }, [id, scope]);
  return name;
}
