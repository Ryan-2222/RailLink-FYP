import { Link } from 'react-router'
import { usePageTitle } from '@/lib/hooks'
import { Empty, PageHeader } from '@/components/ui'

export function NotFoundPage() {
  usePageTitle('Page not found')
  return (
    <>
      <PageHeader title="Page not found" />
      <Empty
        title="There is nothing at this address"
        action={
          <Link to="/" className="font-semibold text-brand-800 underline">
            Go to search
          </Link>
        }
      />
    </>
  )
}
