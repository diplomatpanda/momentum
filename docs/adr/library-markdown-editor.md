# Preserve Markdown as the note format

Notes continue to store Markdown in their existing body field. The formatted
editor loads when the body is activated on the note page. The title, body, and
tags share one draft through the existing versioned save and recovery path.
The source editor holds the original draft, including content outside the
formatted editor's supported syntax. The stored item kind determines body
editability, so changing a subtype tag during autosave keeps the editor open.

Reading uses a separate renderer. It preserves heading and source-line
destinations for existing note and gallery links. Raw HTML remains inert.
Library cards use their existing plain text excerpt.

The editor sends attachments through the existing upload queue. Upload
receipts update the gallery independently of the Markdown draft.
