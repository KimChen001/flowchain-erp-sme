import { A } from "./tokens";

// A row's own small column chart: how a figure went over equal periods, the
// latest one dark. It shows the shape; the row's figures say the amounts.
const STEP = 6, WIDTH = 4, HEIGHT = 24;

export function MiniBars({ values, label, testId }: { values: number[]; label: string; testId?: string }) {
  const top = Math.max(0, ...values);
  const width = values.length * STEP - (STEP - WIDTH);
  return (
    <svg role="img" aria-label={label} width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} className="block shrink-0" data-testid={testId}>
      <title>{label}</title>
      {values.map((value, index) => {
        // A period with nothing keeps a hairline, so the gaps can be counted.
        const height = top > 0 && value > 0 ? Math.max(2, (value / top) * HEIGHT) : 1;
        return <rect key={index} x={index * STEP} y={HEIGHT - height} width={WIDTH} height={height} rx={height > 2 ? 1 : 0} fill={!(value > 0) ? A.gray3 : A.blue} fillOpacity={!(value > 0) || index === values.length - 1 ? 1 : 0.35} />;
      })}
    </svg>
  );
}
