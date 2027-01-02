import "../coast/inlet.css";

// Shared illustration for the More profile and storage surfaces.
// Sea and sky stay in the same place as the subject changes.
export default function CoastInlet({
  subject = "house",
}: {
  subject?: "house" | "cloud" | "book";
}) {
  return (
    <svg
      className="coast-inlet"
      aria-hidden="true"
      data-coast-art=""
      viewBox="0 0 206 142"
      preserveAspectRatio="xMaxYMax meet"
      fill="none"
    >
      <g className="inlet-day">
        <circle cx="126" cy="51" r="31" fill="var(--coast-inlet-sun)" />
        <path fill="var(--coast-inlet-foam)" d="M27 52h92L94 47Q75 28 60 45Z" />
        <path fill="var(--coast-inlet-foam)" d="M133 25h73V10q-15-10-27 7Z" />
      </g>
      <g className="inlet-night" fill="var(--coast-inlet-moon)">
        <path d="M133 17a27 27 0 1 0 24 39 30 30 0 0 1-24-39Z" />
        <path d="m70 24 2 6 5 2-5 2-2 6-2-6-5-2 5-2Z" />
        <circle cx="97" cy="12" r="1.5" />
        <circle cx="189" cy="21" r="2" />
        <circle cx="173" cy="40" r="1.5" />
      </g>
      <path
        d="M60 60q6-2 10 2 3-6 8-6M83 41q7-1 10 3 1-6 7-7"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="2"
      />
      <path
        fill="var(--coast-inlet-mist)"
        d="m0 80 40-9 47 12 41-15 78 18v14H0Z"
      />
      <path
        fill="var(--coast-inlet-hills)"
        d="m34 92 43-12 26 1 36-8 67 15v45H0Z"
      />
      <path fill="var(--coast-inlet-sea)" d="M0 93h206v49H0Z" />
      <path
        fill="var(--coast-inlet-glint)"
        d="m18 104 87-7-35 6Zm56 11 68-7-33 7Z"
      />
      <path
        fill="var(--coast-inlet-foam)"
        d="m96 100 35-4-14 4Zm-34 8 36-2-12 2Z"
      />
      {subject === "house" ? (
        <>
          <path
            fill="var(--coast-inlet-rock)"
            d="m78 124 40-18 23-22 65-13v71H64Z"
          />
          <path
            fill="var(--coast-inlet-pine)"
            d="m18 142 107-24 24 4 57-22v42Z"
          />
          <path
            fill="var(--coast-inlet-meadow)"
            d="m88 121 65-41 53-12v27l-38-2Z"
          />
          <path
            fill="var(--coast-inlet-sun)"
            d="M152 84q-25 22 22 17 23 1 12 9
              l-33 32h-37l56-32q8-5-13-4-39 1-7-22"
          />
          <path
            fill="var(--coast-inlet-pine)"
            d="M111 97q-6-9 0-34 10 23 0 34Z
              m9-4q-6-10 1-40 12 29-1 40Z
              m66-10q-9-11 0-41 10 34 0 41Z
              m11 0q-8-15 0-52 14 36 0 52Z"
          />
          <path
            fill="var(--coast-inlet-foam)"
            d="M129 66l15-15 14 13v22l-29 5Z"
          />
          <path fill="var(--coast-inlet-glint)" d="m158 64 20-2v20l-20 4Z" />
          <path
            fill="var(--coast-inlet-roof)"
            d="m122 69 20-21 26-2 14 17-25 3-14-13-14 16Z"
          />
          <path
            fill="var(--coast-inlet-pine)"
            d="M140 88V74h7v13Zm24-17h7v7h-7Z"
          />
          <path d="M51 111h21l-6 4H55Z" fill="var(--coast-inlet-pine)" />
          <path d="M64 93v16H52Z" fill="var(--coast-inlet-foam)" />
        </>
      ) : subject === "cloud" ? (
        <>
          <path fill="var(--coast-inlet-rock)" d="m67 142 139-35v35Z" />
          <path
            fill="var(--coast-inlet-glint)"
            d="M90 97a20 20 0 0 1 3-40 34 34 0 0 1 66 7 17 17 0 1 1 8 34Z"
          />
          <path
            fill="var(--coast-inlet-foam)"
            d="M87 92a20 20 0 0 1 4-40 34 34 0 0 1 66 7 17 17 0 1 1 7 33Z"
          />
          <path
            d="M124 53v26m-11-11 11 11 11-11"
            stroke="var(--coast-inlet-rock)"
            strokeWidth="6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path fill="var(--coast-inlet-mist)" d="m73 119 92-7-28 7Z" />
        </>
      ) : (
        <g transform="translate(108 42) rotate(12)">
          <rect width="64" height="88" rx="7" fill="var(--coast-inlet-pine)" />
          <rect
            x="3"
            y="72"
            width="60"
            height="13"
            rx="5"
            fill="var(--coast-inlet-foam)"
          />
          <rect width="64" height="79" rx="6" fill="var(--coast-inlet-sea)" />
          <path
            fill="var(--coast-inlet-foam)"
            d="M10 17h43v4H10Zm0 9h28v3H10Z"
          />
          <path fill="var(--coast-inlet-roof)" d="M42 75h11v22l-5-5-6 5Z" />
        </g>
      )}
    </svg>
  );
}
