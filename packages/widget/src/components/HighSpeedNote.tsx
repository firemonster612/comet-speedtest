export function HighSpeedNote({
  downloadBps,
  uploadBps,
  text,
}: {
  downloadBps: number;
  uploadBps: number;
  text: string;
}) {
  if (!text || Math.max(downloadBps, uploadBps) <= 1_050_000_000) return null;
  return <p className="ls-subtitle">{text}</p>;
}
