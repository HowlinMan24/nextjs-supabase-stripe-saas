"use client";
import { createBrowserClient } from "@supabase/ssr";
import { useState } from "react";

export function SignIn() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  return (
    <form
      className="flex gap-2"
      onSubmit={async (e) => {
        e.preventDefault();
        // The anon key is public by design; RLS is what protects the data.
        const supabase = createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
        const { error } = await supabase.auth.signInWithOtp({
          email,
          options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
        });
        setMsg(error ? error.message : "Check your email for the sign-in link.");
      }}
    >
      <input className="border rounded px-3 py-2 flex-1" type="email" required placeholder="you@company.com" value={email} onChange={(e) => setEmail(e.target.value)} />
      <button className="bg-black text-white rounded px-4 py-2">Send magic link</button>
      {msg && <p className="text-sm text-gray-600 w-full">{msg}</p>}
    </form>
  );
}

export function BillingButton({ orgId, action, label }: { orgId: string; action: "checkout" | "portal"; label: string }) {
  const [err, setErr] = useState("");
  return (
    <span>
      <button
        className="border rounded px-3 py-1"
        onClick={async () => {
          setErr("");
          const res = await fetch(`/api/billing/${action}`, { method: "POST", body: JSON.stringify({ orgId }) });
          const data = await res.json();
          if (data.url) window.location.href = data.url;
          else setErr(data.error ?? "failed");
        }}
      >
        {label}
      </button>
      {err && <span className="text-red-600 text-sm ml-2">{err}</span>}
    </span>
  );
}
