import { useState } from "react";

interface CounterProps {
  label: string;
  variant?: "primary" | "ghost";
  disabled?: boolean;
}

function IslandCounter({ label, variant = "primary", disabled = false }: CounterProps) {
  const [count, setCount] = useState(0);

  return (
    <div className="counter">
      <p
        className={`counter-label counter-label--${variant}`}
        data-rendered-variant={variant}
      >
        {disabled ? `${label} (off)` : label}
      </p>
      <button
        type="button"
        className="counter-button"
        disabled={disabled}
        onClick={() => setCount((value) => value + 1)}
      >
        Clicks: {count}
      </button>
    </div>
  );
}

export default function Counter({ label, variant, disabled }: CounterProps) {
  return <IslandCounter label={label} variant={variant} disabled={disabled} />;
}
