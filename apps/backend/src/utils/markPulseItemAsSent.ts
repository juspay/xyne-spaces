/**
 * Pulse actionables frontmatter rewrites. Moved to @xyne/shared (messageFrontmatter): message
 * content is sealed, so they run as compose templates (pulseItemSent, pulseMerchant).
 */
export { markPulseItemAsSent, updatePulseMerchant, type PulseMerchantUpdate } from '@xyne/shared';
