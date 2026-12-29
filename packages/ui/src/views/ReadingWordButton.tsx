import { useEffect, useRef, type ButtonHTMLAttributes } from "react";
/**
 * A held word seeks; movement cancels the gesture so reading remains
 * scrollable.
 */
export default function ReadingWordButton({
  onHold,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { onHold?: () => void }) {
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
        if (e.button !== 0 || !onHold) return;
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
        if (onHold) e.preventDefault();
      }}
      onClick={(e) => {
        if (gesture.current.held) {
          gesture.current.held = false;
          e.preventDefault();
          return;
        }
        e.currentTarget.focus({ preventScroll: true });
        props.onClick?.(e);
      }}
    />
  );
}
