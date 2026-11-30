import { redirect } from 'next/navigation';

// Photo drafts are made with Selly (the assistant over every page); the ones left to check sit in the catalog.
export default function Page() {
  redirect('/app/catalog#drafts');
}
