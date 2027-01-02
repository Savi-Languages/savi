// A sunrise for daily practice, an open book for vocabulary.
// The same coastline lives inside both the Studio shadow root and the app.
export default function StatsScene({ book = false }: { book?: boolean }) {
  return (
    <svg
      className="stats-scene"
      viewBox="0 0 240 158"
      preserveAspectRatio="xMaxYMax meet"
      fill="none"
      aria-hidden="true"
      data-coast-art=""
    >
      <g className="scene-day">
        <circle cx="148" cy="61" r="35" fill="#ffcb43" />
        <path fill="#fff" d="M40 55h94l-23-5q-16-23-36-3Z" />
        <path fill="#fff" d="M155 30h85V17l-18 2q-14-17-31 5Z" />
      </g>
      <g className="scene-night" fill="#ffedbb">
        <path d="M155 21a31 31 0 1 0 26 48 33 33 0 0 1-26-48Z" />
        <path d="m89 40 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" />
        <circle cx="211" cy="24" r="2" />
        <circle cx="115" cy="19" r="1.5" />
        <circle cx="53" cy="12" r="1.5" />
      </g>
      <g stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M86 33q8-2 12 3 2-7 10-8m-43-6q5-1 8 3 2-5 7-6" />
      </g>
      <path fill="#86c6ff" d="m1 103 57-20 33 4 33-16 87 39H0Z" />
      <path fill="#4a94ff" d="m60 109 34-16 35-7 52-38 74 58Z" />
      <path fill="#2369dc" d="m181 48-10 24-28 19 6 1-35 15h126V66Z" />
      <path fill="#fff" d="m154 68 27-20 23 7-20 2-7 8 2-9Z" />
      <path fill="#67baff" d="M0 103h240v55H0Z" />
      <path fill="#287af1" d="m0 123 183-20h57v55H0Z" />
      <path fill="#1053cb" d="m59 158 99-19-52-3 134-25v47Z" />
      <path fill="#0b3485" d="m240 75-25 15-23 4-33 16 52 3 29 10Z" />
      <path fill="#103d96" d="m200 99 4-17 4 15Zm10-4 5-25 5 23Z" />
      <path
        fill="#e9f9ff"
        d="m64 110 35-3 29 1Zm41 6 61-3-18 3Zm12 10 42-3-11 3Z"
      />
      {book ? (
        <g transform="translate(85 76) rotate(-9)">
          <path fill="#082f79" d="M0 7h106l-7 62-52 5-51-10Z" />
          <path fill="#c0ddff" d="M1 0h101l-7 64-48 7-47-12Z" />
          <path
            fill="#fff"
            d="M3-5Q40-3 50 11 78-5 99 0l-6 56q-25-2-46 15-12-15-43-18Z"
          />
          <path fill="#e1eeff" d="M50 11Q78-5 99 0l-6 56q-25-2-46 15Z" />
          <path fill="#ff6841" d="M70 2q4-2 11-2l-2 29-5-6-6 7Z" />
          <path
            stroke="#a0c8fa"
            strokeWidth="3"
            d="M13 12q16 2 27 9m-27 4q13 1 26 8"
          />
        </g>
      ) : (
        <g transform="translate(129 78)">
          <path fill="#fff" d="M0 47h27V0Zm32 0h17L32 20Z" />
          <path fill="#0b3485" d="M-5 51h59l-13 8H5Z" />
          <path fill="#ff603d" d="M27 1v9H12Z" />
          <path fill="#b4e1ff" d="m-11 64 67-2-45 5Z" />
        </g>
      )}
    </svg>
  );
}
