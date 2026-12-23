import { useEffect, useState } from "react";
import { PromptBox } from "./PromptBox";
import "../conformance.css";

/** Two routes that share one component and switch without loading a new document. */
export function ThreadsPage() {
  const [path, setPath] = useState(window.location.pathname);
  useEffect(() => {
    const follow = () => setPath(window.location.pathname);
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);
  return path === "/threads/one" ? <FirstThread /> : <SecondThread />;
}

function FirstThread() {
  return (
    <main className="conformance-page">
      <h1>First thread</h1>
      <PromptBox />
    </main>
  );
}

function SecondThread() {
  return (
    <main className="conformance-page">
      <h1>Second thread</h1>
      <section>
        <p>An earlier message</p>
        <PromptBox />
      </section>
    </main>
  );
}
