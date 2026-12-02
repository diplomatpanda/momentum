# Preserve Markdown as the note format

Notes continue to store Markdown in their existing body field. The formatted
editor loads when a note enters Edit and sends Markdown through the established
versioned save and draft recovery path. The source editor holds the original
draft, including content outside the formatted editor's supported syntax.

Reading uses a separate renderer. It preserves heading and source-line
destinations for existing note and gallery links. Raw HTML remains inert.
Library cards use their existing plain text excerpt.
