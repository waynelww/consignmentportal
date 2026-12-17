'use client'

import { CatalogueView } from '@/components/catalogue/CatalogueView'

// Colour Catalogue for a store login: store view only (codes, no quantities).
// The server decides the view from the login, not from this page.
export default function StoreCataloguePage() {
  return <CatalogueView mode="store" />
}
