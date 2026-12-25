import { describe, expect, it } from "vitest";
import { drawsPage, type PageScripts } from "./pageScripts.ts";
import { injectIdentity } from "./reactIdentity.ts";

const page: PageScripts = {
  head: (attributes) => `<script data-early ${attributes}/>`,
  body: (attributes) => `<script data-client ${attributes}/>`,
};

const ROOT = `import { Links, Scripts } from "react-router";
export function Layout({ children, nonce }) {
  return (
    <html lang="en">
      <head>
        <Links />
      </head>
      <body>
        {children}
        <Scripts nonce={nonce} />
      </body>
    </html>
  );
}`;

const EMAIL = `export const Receipt = ({ total }) => <html><head><title>Receipt</title></head><body><p>{total}</p></body></html>;`;

/** The code without the marks on its elements. */
function transformed(code: string, options: { page?: PageScripts } = { page }): string {
  return (injectIdentity(code, "/app/root.tsx", "/app", options)?.code ?? "").replace(/ data-(?:cid|src)="[^"]*"/g, "");
}

describe("an app that draws its own page", () => {
  it("gets the scripts ahead of what is in its head, and after what is in its body", () => {
    const code = transformed(ROOT);

    expect(code).toMatch(/<head><script data-early [^>]*\/>\s*<Links \/>/);
    expect(code).toMatch(/<Scripts nonce=\{nonce\} \/>\s*<script data-client [^>]*\/><\/body>/);
  });

  it("gives them the nonce of the app's own scripts", () => {
    expect(transformed(ROOT)).toContain("<script data-client nonce={nonce} suppressHydrationWarning/>");
    expect(transformed(ROOT.replace(" nonce={nonce}", ""))).toContain("<script data-client />");
  });

  it("leaves a nonce that only exists inside a function where it is", () => {
    const code = transformed(ROOT.replace("<Scripts nonce={nonce} />", "{files.map(({ src, nonce }) => <script src={src} nonce={nonce} />)}"));

    expect(code).toContain("<script data-client /></body>");
  });

  it("adds nothing to an element whose content comes from a prop", () => {
    const code = transformed(`export const Page = ({ html }) => (
      <html><head><script src="/app.js" /></head><body dangerouslySetInnerHTML={{ __html: html }}></body></html>
    );`);

    expect(code).toContain("data-early");
    expect(code).not.toContain("data-client");
  });

  it("is not an email, or a page to print", () => {
    expect(transformed(EMAIL)).not.toContain("<script");
    expect(transformed(EMAIL.replace("<p>", "<noscript>Open this in a browser</noscript><p>"))).not.toContain("<script");
  });

  it("is left alone unless the scripts are asked for", () => {
    expect(transformed(ROOT, {})).not.toContain("<script");
  });

  it("is recognised by the code of its page", () => {
    expect(drawsPage(ROOT)).toBe(true);
    expect(drawsPage(EMAIL)).toBe(false);
    expect(drawsPage("export const help = 'Put a <html> and a <script> here';")).toBe(false);
  });
});
