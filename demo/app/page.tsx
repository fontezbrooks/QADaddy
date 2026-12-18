import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { getAuth } from "../lib/auth";
import { Dashboard } from "./dashboard";

export default async function HomePage() {
  // Read the headers first: that marks the page as per-request, so the build never opens the database.
  const requestHeaders = await headers();
  const session = await getAuth().api.getSession({ headers: requestHeaders });
  if (!session) {
    redirect("/sign-in");
  }
  return <Dashboard email={session.user.email} />;
}
