import { Banner } from '@/components/ui/Banner.tsx'
import { Button } from '@/components/ui/Button.tsx'
import { useSectionsStore } from '@/stores/sectionsStore.ts'

export function SignedImportBanner() {
  const signedWarnings = useSectionsStore((state) => state.signedWarnings)
  const dismissSignedWarnings = useSectionsStore((state) => state.dismissSignedWarnings)
  if (signedWarnings.length === 0) return null

  return (
    <Banner icon="alert-triangle" label="Signed PDF warning">
      <span className="flex-1 text-sm">
        Digitally signed {signedWarnings.length === 1 ? 'PDF' : 'PDFs'} ({signedWarnings.join(', ')}): merging or editing invalidates existing digital signatures.
      </span>
      <Button onClick={dismissSignedWarnings}>Dismiss</Button>
    </Banner>
  )
}
