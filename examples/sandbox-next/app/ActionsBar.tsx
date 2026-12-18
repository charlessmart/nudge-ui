"use client";

import { ClientBadge } from "./ClientBadge";
import { NavToSecond } from "./NavToSecond";

export function ActionsBar() {
  return (
    <section className="actions">
      <ClientBadge label="client island" tone="accent" disabled={false} />
      <NavToSecond />
    </section>
  );
}
