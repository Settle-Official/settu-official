import { fraunces, inter, sora } from "@/lib/fonts";

// /admin sits outside the app's route groups, so it has to load the type
// system itself — without this the console falls back to monospace.

export default function AdminLayout({ children }: { readonly children: React.ReactNode }) {
  return (
    <div
      className={`${fraunces.variable} ${sora.variable} ${inter.variable} min-h-screen bg-[#191818] font-[family-name:var(--font-sora)] text-white`}
    >
      {children}
    </div>
  );
}
