import { NextResponse, type NextRequest } from "next/server";
import { userClient } from "@/lib/supabase";

/** Magic-link callback: exchanges the one-time code for a session cookie. */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get("code");
  if (code) {
    const supabase = await userClient();
    await supabase.auth.exchangeCodeForSession(code);
  }
  // Only redirect inside this app (no open redirect via a "next" parameter).
  return NextResponse.redirect(new URL("/", request.url));
}
