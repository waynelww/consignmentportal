// WhatsApp share link for a text, with no phone number: wa.me opens the chat
// picker so the person chooses the group. Pure. Used until a WhatsApp API exists.
export const whatsappShareUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`
