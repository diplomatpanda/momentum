"use client";

import { plainTextLinks } from "../lib/plain-text-links";

import type { Element, Root, RootContent } from "hast";
import Markdown from "react-markdown";

const sourceContainers = new Set([
  "blockquote",
  "li",
  "p",
  "pre",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
]);

type MarkdownNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MarkdownNode[];
};

function splitPlainUrls(node: MarkdownNode) {
  if (node.type === "link" || !node.children) return;
  node.children = node.children.flatMap((child): MarkdownNode[] => {
    if (child.type !== "text" || !child.value) {
      splitPlainUrls(child);
      return [child];
    }

    const segments = plainTextLinks(child.value);
    if (!segments.some(({ href }) => href)) return [child];
    return segments.map(({ text, href }) =>
      href
        ? { type: "link", url: href, children: [{ type: "text", value: text }] }
        : { type: "text", value: text },
    );
  });
}

function linkifyPlainUrls() {
  return (tree: MarkdownNode) => splitPlainUrls(tree);
}

function sourceAnchor(id: string): Element {
  return {
    type: "element",
    tagName: "span",
    properties: { id, className: ["note-source-anchor"], ariaHidden: "true" },
    children: [],
  };
}

function markSourceLines(body: string) {
  const lines = body.split(/\r?\n/);

  return () => (tree: Root) => {
    const containersByLine = new Map<number, Element>();
    function visit(node: RootContent) {
      if (node.type !== "element") return;
      if (sourceContainers.has(node.tagName) && node.position) {
        const { start, end } = node.position;
        for (let line = start.line; line <= end.line; line++) {
          containersByLine.set(line, node);
        }
      }
      if (/^h[1-5]$/.test(node.tagName)) {
        node.tagName = "h" + (Number(node.tagName[1]) + 1);
      }
      for (const child of node.children) visit(child);
    }
    for (const node of tree.children) visit(node);

    const leadingAnchors: Element[] = [];
    const byContainer = new Map<Element, Element[]>();
    let currentAnchors = leadingAnchors;
    for (const [index, source] of lines.entries()) {
      const line = index + 1;
      const container = containersByLine.get(line);
      if (container) {
        let anchors = byContainer.get(container);
        if (!anchors) {
          anchors = [];
          byContainer.set(container, anchors);
        }
        currentAnchors = anchors;
      }
      if (!source.trim()) continue;
      currentAnchors.push(sourceAnchor(`source-line-${line}`));
      if (/^#{1,3}\s+(.+?)\s*#*$/.test(source)) {
        currentAnchors.push(sourceAnchor(`note-heading-${line}`));
      }
    }

    tree.children.unshift(...leadingAnchors);
    for (const [container, anchors] of byContainer) {
      container.children.unshift(...anchors);
    }
  };
}

export default function MarkdownNoteRenderer({ body }: { body: string }) {
  return (
    <section id="note-body" className="markdown-note-view">
      <Markdown
        skipHtml
        remarkPlugins={[linkifyPlainUrls]}
        rehypePlugins={[markSourceLines(body)]}
        components={{
          a: ({ children, href, title }) => {
            const external = /^https?:\/\//i.test(href ?? "");
            return (
              <a
                href={href}
                title={title}
                rel={external ? "noreferrer" : undefined}
                target={external ? "_blank" : undefined}
              >
                {children}
              </a>
            );
          },
          img: ({ alt }) => (
            <span className="markdown-image-placeholder">{alt || "Image"}</span>
          ),
        }}
      >
        {body}
      </Markdown>
    </section>
  );
}
