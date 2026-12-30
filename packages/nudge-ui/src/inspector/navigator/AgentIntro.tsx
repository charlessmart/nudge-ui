import type { ReactElement, ReactNode } from "react";
import { IconCopy } from "@tabler/icons-react";
import { copyToClipboard } from "../prompt/copyToClipboard.ts";
import { Button } from "../ui/Button.tsx";
import { showToast } from "../ui/Toast.tsx";
import { AgentAvatars } from "./AgentAvatars.tsx";

export async function copyAgentPrompt(prompt: string): Promise<void> {
  try {
    await copyToClipboard(prompt);
    showToast({ title: "Prompt copied", description: "Paste it into your coding agent." });
  } catch {
    showToast({ tone: "error", title: "Could not copy the prompt", description: "Allow clipboard access for this page, then try again." });
  }
}

/** What stands in an empty folder: what goes there, and how to get an agent to make it. */
export function AgentIntro({ children, prompt, copyTestId }: {
  readonly children: ReactNode;
  readonly prompt: () => string;
  readonly copyTestId: string;
}): ReactElement {
  return (
    <div className="agent-intro">
      <AgentAvatars />
      <p>{children}</p>
      <Button variant="secondary" type="button" data-test={copyTestId} onClick={() => void copyAgentPrompt(prompt())}>
        <IconCopy size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
        Copy prompt
      </Button>
    </div>
  );
}
