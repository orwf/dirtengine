import React from 'react';

interface TitleScreenProps {
  onStart: () => void;
}

export const TitleScreen: React.FC<TitleScreenProps> = ({ onStart }) => {
  return (
    <div
      className="fixed inset-0 z-20 flex flex-col justify-between p-6 md:p-10 pointer-events-none"
      style={{
        background:
          'linear-gradient(90deg, rgba(20,17,14,0.82) 0%, rgba(20,17,14,0.48) 38%, rgba(20,17,14,0.08) 72%, rgba(20,17,14,0) 100%)',
      }}
    >
      <div className="max-w-md pt-6 md:pt-10 pointer-events-auto">
        <svg
          viewBox="0 0 340 76"
          className="w-72 md:w-80 h-auto mb-5"
          role="img"
          aria-label="Dirtworks"
        >
          <path
            d="M4 58 L28 18 L52 38 L70 12 L94 58 Z"
            fill="#d99b1e"
            stroke="#1a1612"
            strokeWidth="3"
          />
          <rect x="6" y="62" width="86" height="6" fill="#e5e0d8" />
          <text
            x="110"
            y="47"
            fill="#f7f4ee"
            fontFamily="Barlow Condensed, sans-serif"
            fontWeight="700"
            fontSize="44"
            letterSpacing="2"
          >
            DIRTWORKS
          </text>
          <text
            x="112"
            y="66"
            fill="#d99b1e"
            fontFamily="Plus Jakarta Sans, sans-serif"
            fontWeight="600"
            fontSize="12"
            letterSpacing="3"
          >
            PERSISTENT EARTHWORKS
          </text>
        </svg>

        <p className="text-sm md:text-base text-stone-200 leading-relaxed mb-7 max-w-sm">
          Carve stratified soil voxels, smash destructible concrete and timber barriers,
          or switch into the aircraft crash test rig to stress the wings, break the airframe apart and deform the ground with real soil displacement.
        </p>

        <button
          type="button"
          data-start="true"
          onClick={onStart}
          className="px-6 py-3 bg-amber-500 hover:bg-amber-400 active:bg-amber-600 text-stone-950 font-semibold text-sm tracking-wide rounded-md shadow-lg transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300 cursor-pointer"
        >
          Start Simulation
        </button>
      </div>

      <div className="text-xs text-stone-200/90 font-mono-tabular tracking-wide">
        VEHICLES: WASD Drive · E/Q Lift · Z/C Curl · F AWD · G Diff · Shift Low · V/B Winch · X Bridge\n        AIRCRAFT: 4 Toggle · W/S Pitch · A/D Roll · Q/E Rudder · C/Z Throttle
      </div>
    </div>
  );
};
