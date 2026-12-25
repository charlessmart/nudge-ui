import { useState } from "react";
import { Badge } from "./Badge";

/** Imports none of Nudge's virtual modules, like any app that only adds the plugin. */
export function App() {
  const [count, setCount] = useState(0);
  const [note, setNote] = useState("");
  return (
    <main className="page">
      <h1>First title</h1>
      <button type="button" onClick={() => setCount(count + 1)}>Count {count}</button>
      <input aria-label="Note" value={note} onChange={(event) => setNote(event.target.value)} />
      <Badge tone="calm" />
    </main>
  );
}
