import { useEffect, useRef, type ButtonHTMLAttributes } from "react";
type WordButton = ButtonHTMLAttributes<HTMLButtonElement>;

export default function ReadingWordButton({
  onHold,
  onClick,
  ...props
}: WordButton & { onHold?: () => void }) {
  const click: WordButton["onClick"] = (event) => {
    event.currentTarget.focus({ preventScroll: true });
    onClick?.(event);
  };
  // Long transcripts do not need gesture state on every untimed word.
  if (!onHold) return <button {...props} onClick={click} />;
  return <SeekableWord {...props} onClick={click} onHold={onHold} />;
}

/**
 * A held word seeks; movement cancels the gesture so reading remains
 * scrollable.
 */
function SeekableWord({ onHold, ...props }: WordButton & { onHold(): void }) {
  const gesture = useRef({
    timer: null as ReturnType<typeof setTimeout> | null,
    x: 0,
    y: 0,
    held: false,
  });
  const cancel = () => {
    if (gesture.current.timer) clearTimeout(gesture.current.timer);
    gesture.current.timer = null;
  };
  useEffect(() => cancel, []);
  return (
    <button
      {...props}
      onPointerDown={(e) => {
        cancel();
        gesture.current = {
          timer: null,
          x: e.clientX,
          y: e.clientY,
          held: false,
        };
        if (e.button !== 0) return;
        gesture.current.timer = setTimeout(() => {
          gesture.current.held = true;
          onHold();
        }, 500);
      }}
      onPointerMove={(e) => {
        if (
          Math.hypot(
            e.clientX - gesture.current.x,
            e.clientY - gesture.current.y,
          ) > 8
        )
          cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onPointerLeave={cancel}
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      onClick={(e) => {
        if (gesture.current.held) {
          gesture.current.held = false;
          e.preventDefault();
          return;
        }
        props.onClick?.(e);
      }}
    />
  );
}
