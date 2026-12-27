import { Lab } from "./parts/Lab";

type Params = Promise<Record<string, string | string[] | undefined>>;

const single = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

// The look is read on the server, so a shared link opens in the look it names with no flash of the default.
export default async function LabPage({ searchParams }: { searchParams: Params }) {
  const params = await searchParams;
  return <Lab typeface={single(params.face)} stage={single(params.stage)} />;
}
