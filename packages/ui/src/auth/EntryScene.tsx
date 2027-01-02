import "../coast/inlet.css";

// Keep the boat, light and horizon inside the portrait crop. Wider panels
// reveal the rest of the headland without stretching the drawing.
export default function EntryScene() {
  return (
    <svg
      aria-hidden="true"
      className="coast-inlet entry-scene"
      data-coast-art=""
      viewBox="0 0 720 520"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
    >
      <path d="M0 0h720v520H0z" fill="var(--coast-inlet-sky)" />
      <g className="inlet-day">
        <circle cx="249" cy="246" r="78" fill="var(--coast-inlet-sun)" />
        <g fill="var(--coast-inlet-foam)">
          <path d="M45 192q61-46 106-10 51-12 73 10l51 6-233 2z" />
          <path d="M302 111l66-9q27-30 59-13 37-46 85 3l98 12z" />
        </g>
      </g>
      <g className="inlet-night" fill="var(--coast-inlet-moon)">
        <path d="M268 159a52 52 0 1 0 35 85 60 60 0 0 1-35-85" />
        <path
          d="m394 65 3 8 7 3-7 2-3 9-2-9-7-2 7-3zM317 143l2 6
          6 2-6 2-2 6-2-6-6-2 6-2z"
        />
        <circle cx="240" cy="126" r="2" />
        <circle cx="435" cy="117" r="2.5" />
        <circle cx="348" cy="95" r="2" />
        <circle cx="525" cy="153" r="2" />
        <path d="m473 167-124-33-64 37 188 2" opacity=".32" />
      </g>
      <g
        className="inlet-day"
        stroke="var(--coast-inlet-pine)"
        strokeWidth="4"
        strokeLinecap="round"
      >
        <path
          d="M312 165q19-2 23 9 2-14 19-17M366 191q10-1 14 7
          1-9 12-12M344 135q11 0 14 7 2-10 14-12"
        />
      </g>
      <path
        fill="var(--coast-inlet-mist)"
        d="m0 232 119 18 55-9 96 34 68-23 82 27 83-29 217 25v73H0z"
      />
      <path
        fill="var(--coast-inlet-hills)"
        d="m0 258 159-7 49 30 79 6 105-9 134-21 194-12v131H0z"
      />
      <path fill="var(--coast-inlet-sea)" d="M0 292h720v228H0z" />
      <path
        fill="var(--coast-inlet-glint)"
        d="M0 292h419l-186 10
        91 3-324 16zm49 70 208-10-35 6zm95 67 210-13-57 7z"
      />
      <g className="scene-glints" fill="var(--coast-inlet-foam)">
        <path
          d="m152 321 131-7-32 5zm64 15 104-6-83 7zm-70 54
          204-8-81 7zm149 69 95-6-24 5zM226 368l63-3-24 4z"
        />
      </g>
      <path fill="var(--coast-inlet-pine)" d="M460 176h24v26h-24z" />
      <path
        stroke="var(--coast-inlet-pine)"
        strokeLinecap="round"
        strokeWidth="4"
        d="M472 143v24"
      />
      <path fill="var(--coast-inlet-roof)" d="m451 177 21-20 21 20z" />
      <path fill="var(--coast-inlet-sun)" d="M465 178h14v14h-14z" />
      <path fill="var(--coast-inlet-foam)" d="M459 198h25l11 76h-48z" />
      <path fill="var(--coast-inlet-glint)" d="M478 199h6l11 75h-12z" />
      <path
        fill="var(--coast-inlet-roof)"
        d="M457 212h29l2 13h-33zm-5 30h39l2 14h-43z"
      />
      <path
        fill="var(--coast-inlet-pine)"
        d="M451 191h42v8h-42z
        M468 263h8v15h-8zm2-34h4v9h-4z"
      />
      <path
        fill="var(--coast-inlet-rock)"
        d="m720 188-158 54-145 33
        -43 28-54 17 126 27 47 67 227 28z"
      />
      <path
        fill="var(--coast-inlet-meadow)"
        d="m347 311 71-42 122-29
        180-55v38l-231 50-69 3z"
      />
      <path
        fill="var(--coast-inlet-pine)"
        d="m720 235-95 8-80 44
        -92 12 42 8-75 23 42-3-16 21 38 34 118 109 118 29z"
      />
      <path fill="var(--coast-inlet-foam)" d="M390 285v-24l14-14 16 12v19z" />
      <path fill="var(--coast-inlet-glint)" d="m420 259 25-5v18l-25 6z" />
      <path
        fill="var(--coast-inlet-roof)"
        d="m381 266 22-23 34-4 14 17-32 5-15-13-17 18z"
      />
      <path
        fill="var(--coast-inlet-pine)"
        d="M401 282v-16h7v14zm26-19
        h8v7h-8zm76-11q-11-1-1-44 13 40 1 44zm20-5q-12-2-4-56
        14 52 4 56zm20-4q-12-1-6-42 14 39 6 42z"
      />
      <g className="scene-boat">
        <path
          fill="var(--coast-inlet-foam)"
          d="m275 300-4 50h-32zm5 11v39h22z"
        />
        <path
          fill="var(--coast-inlet-pine)"
          d="M275 298h3v57h-3zm-42 56h76l-16 10h-49z"
        />
        <path fill="var(--coast-inlet-glint)" d="m240 371 56-3-10 4z" />
      </g>
      <path
        fill="var(--coast-inlet-rock)"
        d="m0 389 181 65 55 45 103 21H0zm720 48-182-21-160 104h342z"
      />
      <path
        fill="var(--coast-inlet-pine)"
        d="m0 458 190 23 88 39H0zm720-22-187 6-123 78h310z"
      />
    </svg>
  );
}
