// Xocks Card privacy notice — the ONE place its text lives.
// STATUS: DRAFT. For Jackson & Wayne to review before the card goes live.
// Bump NOTICE_VERSION whenever the wording changes: every consent row stores the version it was given under.
export const NOTICE_VERSION = 'xocks-card-2026-12-draft-1'
export const NOTICE_STATUS: 'DRAFT' | 'APPROVED' = 'DRAFT'
export const DATA_PROTECTION_CONTACT = 'Vaernand, Xocks'

export const PRIVACY_NOTICE = {
  en: {
    title: 'Privacy notice (DRAFT)',
    body: [
      'DRAFT — for Jackson & Wayne to review. Not for publication.',
      'Xocks collects your first name, WhatsApp number, email, birthday month and where you got this card, so that we can issue your Xocks Card voucher and contact you about it.',
      'We use these details to: issue and manage your voucher; send WhatsApp or email messages about your voucher and Xocks news if you agree; and, if you opt in, enter you into the monthly lucky draw.',
      'Your voucher code is personal and single use. It works online at xocks.co, or in person only at the Xocks kiosk in Central Market.',
      'Your details are kept by Xocks and are not sold. You can ask us to see, correct or delete your details at any time.',
      `Data protection contact: ${DATA_PROTECTION_CONTACT}.`,
    ],
  },
  ms: {
    title: 'Notis privasi (DRAFT)',
    body: [
      'DRAFT — untuk semakan Jackson & Wayne. Bukan untuk diterbitkan.',
      'Xocks mengumpul nama pertama, nombor WhatsApp, emel, bulan hari lahir dan tempat anda mendapat kad ini, supaya kami dapat mengeluarkan baucar Xocks Card anda dan menghubungi anda mengenainya.',
      'Kami guna maklumat ini untuk: mengeluarkan dan mengurus baucar anda; menghantar mesej WhatsApp atau emel mengenai baucar dan berita Xocks jika anda bersetuju; dan, jika anda memilih, memasukkan anda ke dalam cabutan bertuah bulanan.',
      'Kod baucar anda adalah peribadi dan hanya boleh digunakan sekali. Ia boleh digunakan secara dalam talian di xocks.co, atau secara fizikal hanya di kiosk Xocks di Central Market.',
      'Maklumat anda disimpan oleh Xocks dan tidak dijual. Anda boleh meminta kami melihat, membetulkan atau memadam maklumat anda pada bila-bila masa.',
      `Hubungan perlindungan data: ${DATA_PROTECTION_CONTACT}.`,
    ],
  },
} as const

export const DRAW_CONSENT_TEXT = {
  en: 'Enter me into the monthly lucky draw. (This consent is required to join the draw.)',
  ms: 'Masukkan saya ke dalam cabutan bertuah bulanan. (Persetujuan ini diperlukan untuk menyertai cabutan.)',
} as const

export const PRIVACY_CONSENT_TEXT = {
  en: 'I agree to the privacy notice (required to register).',
  ms: 'Saya bersetuju dengan notis privasi (diperlukan untuk mendaftar).',
} as const
