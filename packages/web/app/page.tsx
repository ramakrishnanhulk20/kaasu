import Link from "next/link";

export default function Home() {
  return (
    <main className="mx-auto w-full max-w-[640px] px-6 pt-16 pb-24">
      <Link href="/lab" className="underline">
        Open the demo
      </Link>
    </main>
  );
}
