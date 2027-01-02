import { generatedTile } from "../../lib/showTile";

// The same title keeps its cover across Home, Books and Library.
export function CoastJacket({
  title,
  identity,
}: {
  title: string;
  identity?: string;
}) {
  const { scene, initials } = generatedTile(identity ?? "book:" + title, title);
  return (
    <span
      className="home-jacket"
      data-coast-art=""
      data-scene={scene}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 360 222"
        preserveAspectRatio="xMidYMid slice"
        aria-hidden="true"
      >
        <path fill="var(--sky)" d="M0 0h360v222H0z" />
        <circle
          cx={scene === 3 ? 188 : 248}
          cy={scene === 2 ? 66 : 75}
          r={scene === 3 ? 66 : scene === 2 ? 29 : 47}
          fill="var(--sun)"
        />
        <path
          fill="var(--coast-on-art)"
          opacity=".7"
          d={
            "M107 66q14-1 17-5 6-8 16-2 11-14 22-4 8 7 27 " +
            "8l46 2Zm158-38q17-1 24-6 9-7 15-2 15-9 24 0L360 " +
            "23.86V27.21Z"
          }
        />
        <path
          fill="var(--haze)"
          d={
            "M0 100q38-10 72 3l43-17 32 13 9-3 33 13 47-3 " +
            "70-26 26 3 28-11v60H0Z"
          }
        />
        {scene === 1 && (
          <path
            fill="var(--far)"
            d={"M-20 123 115 84l28 6 49-45 61 50 38-10 69 " + "27v80H0Z"}
          />
        )}
        <path fill="var(--water)" d="M0 109l54 6 78-3 78 6 150-5v109H0Z" />
        <path
          fill="var(--far)"
          d={
            "M360 87q-20-1-35 7l-23 3-22 12-28 6 108-1ZM0 " +
            "91l13 5 20-3 55 14 14 6 22 1-124 6Z"
          }
        />
        <path
          fill="var(--coast-on-art)"
          opacity=".74"
          d={
            "M177 120l116-1-9 2-33 1-8 3-35-2 13-2Zm42 8 " +
            "53-1-36 3Zm15 7 53 1-24 2Zm-135-9 94 1-38 " +
            "2Zm-82 10 95 3-46 1Zm107 12 91-3-12 3-33 " +
            "2Zm77-8 26 1-16 1Zm-49-24 32 1-12 1Z"
          }
        />
        <path
          fill="var(--near)"
          fillRule="nonzero"
          d={
            "M360 119q-41 0-64 23l-22 6-19 11-42 6-33 10-45 " +
            "47h225ZM0 127v95h173l-54-64-42-7-29-16Z"
          }
        />
        <path
          fill="var(--far)"
          d={"M360 161l-31-13-25 9 14-12-35 12 9-10 21-12 " + "31-9 16-5Z"}
        />
        <g
          fill="none"
          stroke="var(--near)"
          strokeWidth="2.3"
          strokeLinecap="round"
        >
          <path
            d={
              "M162 42q7-2 10 3 2-7 11-9m-45 10q5 0 8 4 1-5 " +
              "8-7m35 11q5 0 7 3 1-4 5-5"
            }
          />
        </g>
        {scene === 1 && (
          <path
            fill="var(--near)"
            d={
              "M265 173v-36h-17l14-22h-9l16-32 16 32h-9l14 " +
              "22h-17v36Zm33-19v-38h-20l18-24h-13l21-41 22 " +
              "41h-14l18 24h-21v38Z"
            }
          />
        )}
        {scene === 3 && (
          <g fill="var(--near)">
            <path
              d={
                "M93 141h203v5H93zm16 0v59h8v-59zm49 " +
                "0v59h8v-59zm49 0v59h8v-59zm49 0v59h8v-59Z"
              }
            />
            <path d="M147 140v-19h115l12 14v5z" />
            <path
              stroke="var(--sky)"
              strokeWidth="6"
              strokeDasharray="9 5"
              d="M153 129h105"
            />
          </g>
        )}
        {scene === 0 && (
          <g>
            <path
              fill="var(--coast-on-art)"
              d="M181 99v34h-21Zm3 10 12 24h-12Z"
            />
            <path fill="var(--near)" d="M155 135h46l-8 6h-30Z" />
          </g>
        )}
      </svg>
      <span className="coast-cover-placeholder">{initials}</span>
    </span>
  );
}
