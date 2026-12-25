export function Badge({ tone }: { tone?: "calm" | "loud" }) {
  return <p className="badge" data-tone={tone}>Badge</p>;
}
