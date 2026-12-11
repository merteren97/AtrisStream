import { useId } from "react";
import { resolveAccentTheme, type AccentThemeId } from "../lib/themes";

interface AtrisStreamLogoProps {
  themeId?: AccentThemeId | string | null;
  className?: string;
  showTile?: boolean;
}

const LEFT_WING =
  "M8730 2659 l0 -675 -38 -57 c-21 -31 -56 -86 -77 -122 -40 -68 -48 -81 -192 -305 -49 -77 -109 -173 -132 -213 -24 -41 -84 -136 -134 -212 -51 -76 -119 -182 -152 -235 -33 -53 -90 -143 -126 -199 -37 -57 -85 -134 -108 -172 -23 -38 -70 -113 -104 -166 -34 -53 -113 -177 -176 -275 -113 -177 -193 -303 -265 -418 -21 -33 -91 -143 -155 -245 -167 -263 -337 -533 -495 -786 -28 -43 -89 -140 -137 -214 -47 -75 -96 -155 -108 -178 -12 -23 -30 -48 -41 -54 -11 -7 -20 -17 -20 -23 0 -5 -30 -57 -66 -115 -37 -58 -105 -168 -152 -245 -47 -77 -111 -178 -142 -225 -32 -47 -88 -134 -125 -195 -38 -60 -102 -160 -142 -222 -65 -99 -78 -113 -107 -119 -47 -8 -1383 -1 -1392 8 -4 4 4 25 18 45 14 21 60 94 102 163 43 69 87 139 98 155 11 17 71 113 134 215 62 102 145 235 184 295 181 282 326 511 401 635 46 74 124 198 174 275 50 77 115 181 145 230 29 50 83 135 120 190 58 88 174 273 254 405 15 25 59 95 99 156 40 60 86 131 102 158 112 177 363 572 431 678 35 54 71 112 80 130 9 18 67 110 129 203 157 239 210 328 197 333 -6 2 -48 26 -94 54 -46 28 -126 75 -178 103 -235 129 -301 166 -395 220 -155 91 -222 128 -330 184 -55 29 -101 54 -104 57 -2 2 43 26 100 53 57 27 216 103 353 170 137 66 250 121 252 121 2 0 108 51 236 114 128 62 361 175 518 251 440 212 959 464 1235 599 277 136 295 144 313 145 9 1 12 -140 12 -675z";

export function AtrisStreamLogo({
  themeId,
  className = "h-8 w-8",
  showTile = false,
}: AtrisStreamLogoProps) {
  const uid = useId().replace(/:/g, "");
  const theme = resolveAccentTheme(themeId);
  const bgId = `as-bg-${uid}`;
  const whiteId = `as-w-${uid}`;
  const frontId = `as-f-${uid}`;
  const clipId = `as-c-${uid}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 1024 1024"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <defs>
        {showTile && (
          <>
            <radialGradient id={bgId} cx="28%" cy="22%" r="82%">
              <stop offset="0%" stopColor={theme.tileTint} />
              <stop offset="68%" stopColor="#0A0D14" />
              <stop offset="100%" stopColor="#05070C" />
            </radialGradient>
            <clipPath id={clipId}>
              <rect width="1024" height="1024" rx="224" />
            </clipPath>
          </>
        )}
        <linearGradient id={whiteId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#DCE8F8" />
        </linearGradient>
        <linearGradient id={frontId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={theme.frontGrad[0]} />
          <stop offset="50%" stopColor={theme.frontGrad[1]} />
          <stop offset="100%" stopColor={theme.frontGrad[2]} />
        </linearGradient>
      </defs>

      <g clipPath={showTile ? `url(#${clipId})` : undefined}>
        {showTile && <rect width="1024" height="1024" fill={`url(#${bgId})`} />}
        <g
          transform={
            showTile
              ? "translate(178 206) scale(0.90) translate(-394 -1205)"
              : "translate(128 158) scale(1.04) translate(-394 -1205)"
          }
        >
          <g transform="translate(0 1559) scale(0.1 -0.1)">
            <path fill={`url(#${whiteId})`} d={LEFT_WING} />
          </g>
          <path
            d="M846 1538 C846 1516 870 1502 889 1513 L1106 1638 C1125 1649 1125 1677 1106 1688 L889 1813 C870 1824 846 1810 846 1788 Z"
            fill={theme.echoColor}
            fillOpacity="0.54"
          />
          <path
            d="M760 1582 C760 1560 784 1546 803 1557 L1020 1682 C1039 1693 1039 1721 1020 1732 L803 1857 C784 1868 760 1854 760 1832 Z"
            fill={`url(#${frontId})`}
          />
          <path
            d="M808 1634 L934 1707 L808 1780"
            stroke="#FFFFFF"
            strokeOpacity="0.48"
            strokeWidth="22"
            strokeLinecap="round"
            strokeLinejoin="round"
            fill="none"
          />
        </g>
      </g>
    </svg>
  );
}
