"use client";

import {
  BlockTypeSelect,
  BoldItalicUnderlineToggles,
  codeBlockPlugin,
  CodeToggle,
  CreateLink,
  headingsPlugin,
  InsertCodeBlock,
  linkDialogPlugin,
  linkPlugin,
  listsPlugin,
  ListsToggle,
  markdownShortcutPlugin,
  MDXEditor,
  type MDXEditorMethods,
  quotePlugin,
  Separator,
  thematicBreakPlugin,
  toolbarPlugin,
  type Translation,
  useCodeBlockEditorContext,
  UndoRedo,
} from "@mdxeditor/editor";
import "@mdxeditor/editor/style.css";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { defaultUrlTransform } from "react-markdown";

export type MarkdownNoteEditorProps = {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  autoFocus?: boolean;
  attachmentPicker?: ReactNode;
};

function PlainCodeEditor({ code }: { code: string }) {
  const { setCode } = useCodeBlockEditorContext();
  return (
    <textarea
      className="markdown-note-code-source"
      value={code}
      onChange={(event) => setCode(event.target.value)}
      aria-label="Code block"
      spellCheck={false}
    />
  );
}

const plainCodeBlockDescriptor = {
  priority: 0,
  match: () => true,
  Editor: PlainCodeEditor,
};

const editorTranslation: Translation = (key, fallback, variables = {}) => {
  if (key === "contentArea.editableMarkdown") return "Note text";
  return Object.entries(variables).reduce(
    (message, [name, value]) =>
      message.replaceAll(`{{${name}}}`, String(value)),
    fallback,
  );
};

/** Client-only rich Markdown editor that keeps the original source intact until edited. */
export default function MarkdownNoteEditor({
  id,
  value,
  onChange,
  disabled,
  autoFocus,
  attachmentPicker,
}: MarkdownNoteEditorProps) {
  const lastEditorValue = useRef(value);
  const formattedEditor = useRef<MDXEditorMethods>(null);
  const sourceInput = useRef<HTMLTextAreaElement>(null);
  const [parseError, setParseError] = useState(false);
  const [editorVersion, setEditorVersion] = useState(0);
  const [sourceMode, setSourceMode] = useState(false);

  useEffect(() => {
    if (value === lastEditorValue.current) return;
    lastEditorValue.current = value;
    setParseError(false);
    setEditorVersion((current) => current + 1);
  }, [value]);

  useEffect(() => {
    if (!autoFocus || disabled) return;
    const frame = requestAnimationFrame(() => {
      if (parseError || sourceMode)
        sourceInput.current?.focus({ preventScroll: true });
      else formattedEditor.current?.focus(undefined, { preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, disabled, editorVersion, parseError, sourceMode]);

  if (parseError) {
    return (
      <div className="markdown-note-editor markdown-note-editor-fallback">
        <p className="form-note" role="alert">
          Opened in Source mode to preserve this note’s Markdown.
        </p>
        {attachmentPicker && (
          <div className="markdown-note-editor-modebar">{attachmentPicker}</div>
        )}
        <textarea
          id={id}
          ref={sourceInput}
          value={value}
          onChange={(event) => {
            lastEditorValue.current = event.target.value;
            onChange(event.target.value);
          }}
          aria-label="Note text"
          disabled={disabled}
          className="markdown-note-source"
          spellCheck
        />
      </div>
    );
  }

  return (
    <div
      id={id}
      className="markdown-note-editor"
      data-disabled={disabled ? "true" : undefined}
    >
      <div className="markdown-note-editor-modebar">
        <button
          type="button"
          className="button button-ghost"
          aria-pressed={sourceMode}
          onClick={() => setSourceMode((current) => !current)}
          disabled={disabled}
        >
          {sourceMode ? "Formatted" : "Source"}
        </button>
        {attachmentPicker}
      </div>
      {sourceMode ? (
        <textarea
          id={`${id}-source`}
          ref={sourceInput}
          value={value}
          onChange={(event) => {
            lastEditorValue.current = event.target.value;
            onChange(event.target.value);
          }}
          aria-label="Note text"
          disabled={disabled}
          className="markdown-note-source"
          spellCheck
        />
      ) : (
        <MDXEditor
          key={editorVersion}
          translation={editorTranslation}
          className="momentum-markdown-theme"
          markdown={value}
          ref={formattedEditor}
          trim={false}
          readOnly={disabled}
          suppressHtmlProcessing
          contentEditableClassName="markdown-note-content"
          onChange={(markdown, initialMarkdownNormalize) => {
            if (initialMarkdownNormalize) return;
            lastEditorValue.current = markdown;
            onChange(markdown);
          }}
          onError={() => setParseError(true)}
          plugins={[
            headingsPlugin(),
            listsPlugin(),
            quotePlugin(),
            thematicBreakPlugin(),
            codeBlockPlugin({
              codeBlockEditorDescriptors: [plainCodeBlockDescriptor],
              defaultCodeBlockLanguage: "text",
            }),
            linkPlugin({
              validateUrl: (url) => Boolean(defaultUrlTransform(url)),
            }),
            linkDialogPlugin(),
            markdownShortcutPlugin(),
            toolbarPlugin({
              toolbarContents: () => (
                <>
                  <UndoRedo />
                  <Separator />
                  <BoldItalicUnderlineToggles options={["Bold", "Italic"]} />
                  <ListsToggle />
                  <BlockTypeSelect />
                  <CodeToggle />
                  <InsertCodeBlock />
                  <CreateLink />
                </>
              ),
            }),
          ]}
        />
      )}
    </div>
  );
}
