'use client'

import { CatalogueView } from '@/components/catalogue/CatalogueView'

// Colour Catalogue (admin + ops): live Office (HQ) stock, read-only, with quantities.
export default function AdminCataloguePage() {
  return <CatalogueView mode="admin" />
}
