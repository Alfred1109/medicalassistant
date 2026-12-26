// Reading direction is independent of delivery state and sender identity.
export function messageBubble(outgoing: boolean) {
  return {
    px: 2, py: 1.25, lineHeight: 1.7, overflowWrap: 'anywhere',
    borderRadius: outgoing
      ? 'var(--radius-bubble) var(--radius-bubble) var(--radius-tail) var(--radius-bubble)'
      : 'var(--radius-bubble) var(--radius-bubble) var(--radius-bubble) var(--radius-tail)',
    bgcolor: outgoing ? 'primary.light' : 'background.default',
    boxShadow: 'inset 0 0 0 1px color-mix(in srgb, currentColor 6%, transparent)',
    color: 'text.primary',
  } as const;
}
