import { Fragment } from "react";
import { plainTextLinks } from "../lib/plain-text-links";

export function LinkifiedText({ text }: { text: string }) {
  return plainTextLinks(text).map(({ text, href }, index) =>
    href ? (
      <a
        className="detected-link"
        href={href}
        key={index}
        target="_blank"
        rel="noreferrer"
      >
        {text}
      </a>
    ) : (
      <Fragment key={index}>{text}</Fragment>
    ),
  );
}
