// Fired after a pane restores its reading position in response to a width change.
// A linked pane should treat that scroll as layout work, not as user input.
export const PDF_VIEWPORT_RESIZED = 'paperead:pdf-viewport-resized'
// Hand-tool drag passes the new position to the linked pane in the same input turn.
export const PDF_PANE_PANNED = 'paperead:pdf-pane-panned'
