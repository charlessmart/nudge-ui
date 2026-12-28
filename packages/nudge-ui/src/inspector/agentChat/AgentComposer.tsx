import { Menu } from "@base-ui/react/menu";
import { IconArrowUp, IconCheck, IconChevronDown, IconX } from "@tabler/icons-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactElement } from "react";
import { useCanvasCards, useFocusedCardId, useSelectedCardId } from "../canvas/canvasStore.ts";
import { iterationId } from "../canvas/frameContent.ts";
import { changeKey } from "../changes/model.ts";
import { useFrameComments } from "../comments/store.ts";
import { getEditableCardId, useChanges, useDrafts } from "../drafts/store.ts";
import { getStructuralChanges, subscribeStructuralChanges } from "../projection/structuralProjection.ts";
import { countPromptChanges } from "../prompt/generatePrompt.ts";
import { handoffChangeFingerprint, handoffStructuralFingerprint } from "../prompt/handoffVerification.ts";
import { loadCustomInstructions } from "../prompt/promptSettings.ts";
import { getNudgeUiRuntimeConfig } from "../runtime/runtimeConfig.ts";
import { useSelectedElements } from "../selection/selectionStore.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { portalContainer } from "../ui/portalContainer.ts";
import { showToast } from "../ui/Toast.tsx";
import { prepareHandoff, recordHandoff } from "../workspace/handoff.ts";
import { buildMessage, elementLabel } from "./message.ts";
import { chooseT3Chat, refreshT3Status, sendToT3, useT3Chat, useT3Status } from "./t3Client.ts";

function Chip({ label, onRemove, test }: { readonly label: string; readonly onRemove: () => void; readonly test: string }): ReactElement {
  return (
    <span className="agent-composer__chip" data-test={test}>
      <span className="agent-composer__chip-label">{label}</span>
      <button type="button" className="agent-composer__chip-remove" aria-label={`Leave out ${label}`} onClick={onRemove}>
        <IconX size={12} stroke={2} aria-hidden="true" />
      </button>
    </span>
  );
}

/** Sends a request, with what is selected and edited, to the person's own chat in T3 Code. Shown only when that is possible. */
export function AgentComposer(): ReactElement | null {
  const { available, chats } = useT3Status();
  const chatId = useT3Chat();
  const elements = useSelectedElements();
  const changes = useChanges();
  const comments = useFrameComments();
  useDrafts();
  const structuralChanges = useSyncExternalStore(subscribeStructuralChanges, getStructuralChanges, getStructuralChanges);
  const cardId = getEditableCardId(useSelectedCardId(), useFocusedCardId());
  const design = iterationId(useCanvasCards().find((card) => card.id === cardId)?.content);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [leftOutSelection, setLeftOutSelection] = useState<typeof elements | null>(null);
  /** The edits the person left out, or that the agent already has. */
  const [leftOutEdits, setLeftOutEdits] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    void refreshT3Status();
  }, []);
  // T3 Code may be opened after this page.
  useEffect(() => {
    if (available) return;
    const refresh = (): void => { void refreshT3Status(); };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [available]);

  if (!available) return null;

  const editCount = countPromptChanges(changes, structuralChanges) + comments.length;
  const editsKey = JSON.stringify([
    design ?? null,
    changes.map((change) => [changeKey(change), handoffChangeFingerprint(change)]),
    structuralChanges.map(handoffStructuralFingerprint),
    comments.map((comment) => [comment.id, comment.note]),
  ]);
  const withEdits = (editCount > 0 || design !== undefined) && leftOutEdits !== editsKey;
  const withSelection = elements.length > 0 && leftOutSelection !== elements;
  const chat = chats.find((candidate) => candidate.id === chatId);
  const canSend = !sending && (text.trim() !== "" || withEdits);

  async function send(): Promise<void> {
    if (!canSend) return;
    if (!chat) {
      setPickerOpen(true);
      return;
    }
    setSending(true);
    setError(null);
    try {
      const config = getNudgeUiRuntimeConfig();
      const handoff = withEdits
        ? await prepareHandoff({
          cardId,
          hints: { framework: config.framework, stylingSystem: config.stylingSystem },
          customInstructions: loadCustomInstructions(config.projectId),
        })
        : null;
      await sendToT3({
        chatId: chat.id,
        message: buildMessage({ text, elements: withSelection ? elements : [], edits: handoff?.prompt ?? null }),
      });
      if (handoff) {
        recordHandoff(handoff);
        setLeftOutEdits(editsKey);
      }
      setText("");
      showToast({ title: chat.running ? "Sent. The agent gets it after its current work" : "Sent", description: chat.title });
      void refreshT3Status();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The message could not be sent. Try again.");
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Escape") {
      event.currentTarget.blur();
      return;
    }
    // Enter also confirms a word being composed, in Japanese for example.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send();
  }

  const selectionLabel = elements.length === 1 ? elementLabel(elements[0]!) : `${elements.length} elements`;
  const editsLabel = editCount > 0 ? `${editCount} ${editCount === 1 ? "edit" : "edits"}` : "This design";

  return (
    <div className="agent-composer" data-test="agent-composer">
      <div className="agent-composer__box" onClick={(event) => { if (event.target === event.currentTarget) field.current?.focus(); }}>
        {withSelection || withEdits ? (
          <div className="agent-composer__chips">
            {withSelection ? <Chip label={selectionLabel} test="agent-selection" onRemove={() => setLeftOutSelection(elements)} /> : null}
            {withEdits ? <Chip label={editsLabel} test="agent-edits" onRemove={() => setLeftOutEdits(editsKey)} /> : null}
          </div>
        ) : null}
        <textarea
          ref={field}
          className="agent-composer__field"
          data-test="agent-message"
          aria-label="Message to the agent"
          placeholder={withEdits ? "Add a note, or just send" : "Ask for a change…"}
          rows={1}
          value={text}
          readOnly={sending}
          onChange={(event) => { setText(event.target.value); setError(null); }}
          onKeyDown={onKeyDown}
        />
        <div className="agent-composer__footer">
          <Menu.Root
            modal={false}
            open={pickerOpen}
            onOpenChange={(open) => {
              setPickerOpen(open);
              if (open) void refreshT3Status();
            }}
          >
            <Menu.Trigger className="agent-composer__chat" data-test="agent-chat" aria-label={chat ? `Sends to ${chat.title}` : undefined}>
              <span className="agent-composer__chat-label">{chat?.title ?? "Choose a T3 chat"}</span>
              <IconChevronDown size="var(--icon-size-small)" stroke="var(--icon-stroke-width)" aria-hidden="true" />
            </Menu.Trigger>
            <Menu.Portal container={portalContainer()}>
              <Menu.Positioner className="inspector-popover__positioner" side="bottom" align="start" sideOffset={6}>
                <Menu.Popup className="inspector-popover__popup copy-prompt__menu" data-test="agent-chats">
                  {chats.length ? (
                    <Menu.RadioGroup value={chatId} onValueChange={(id: string) => { chooseT3Chat(id); setError(null); }}>
                      {chats.map(({ id, title, running }) => (
                        <Menu.RadioItem key={id} value={id} closeOnClick className="copy-prompt__menu-item" label={title}>
                          <span className="copy-prompt__menu-content">
                            <span className="copy-prompt__menu-title">{title}</span>
                            {running ? <span className="copy-prompt__menu-description">Working</span> : null}
                          </span>
                          <Menu.RadioItemIndicator>
                            <IconCheck size="var(--icon-size-small)" stroke={1.8} aria-hidden="true" />
                          </Menu.RadioItemIndicator>
                        </Menu.RadioItem>
                      ))}
                    </Menu.RadioGroup>
                  ) : (
                    <p className="agent-composer__empty">No open chats for this project. Start one in T3 Code first.</p>
                  )}
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
          <IconButton
            label={sending ? "Sending" : "Send"}
            variant="primary"
            className="agent-composer__send"
            data-test="agent-send"
            disabled={!canSend}
            aria-busy={sending ? "true" : undefined}
            onClick={() => void send()}
          >
            <IconArrowUp size="var(--icon-size-small)" stroke={1.8} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      {error ? <p className="copy-prompt__hint" data-test="agent-error" role="alert">{error}</p> : null}
    </div>
  );
}
