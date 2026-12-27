import React, { useMemo } from 'react';
import type { Restaurant, RiderProfile } from '../types';

interface DelhiMapProps {
  restaurants?: Restaurant[];
  riders?: RiderProfile[];
  focusRestaurant?: { lat: number; lng: number; name: string } | null;
  deliveryPin?: { lat: number; lng: number } | null;
  activeRiderLocation?: { lat: number; lng: number; heading?: number; label?: string } | null;
  riderTrail?: Array<{ lat: number; lng: number }>;
  interactivePick?: boolean;
  onPickLocation?: (lat: number, lng: number) => void;
  heightClass?: string;
}

// Bounds centered on New Delhi / Connaught Place matching the PDF guide (28.6139, 77.209)
const MIN_LAT = 28.600;
const MAX_LAT = 28.629;
const MIN_LNG = 77.193;
const MAX_LNG = 77.226;
const W = 720;
const H = 400;

function project(lat: number, lng: number): { x: number; y: number } {
  const x = ((lng - MIN_LNG) / (MAX_LNG - MIN_LNG)) * W;
  const y = H - ((lat - MIN_LAT) / (MAX_LAT - MIN_LAT)) * H;
  return {
    x: Math.max(24, Math.min(W - 24, x)),
    y: Math.max(24, Math.min(H - 24, y)),
  };
}

function unproject(xRatio: number, yRatio: number): { lat: number; lng: number } {
  const lng = MIN_LNG + xRatio * (MAX_LNG - MIN_LNG);
  const lat = MAX_LAT - yRatio * (MAX_LAT - MIN_LAT);
  return {
    lat: Number(lat.toFixed(5)),
    lng: Number(lng.toFixed(5)),
  };
}

export const DelhiMap: React.FC<DelhiMapProps> = ({
  restaurants = [],
  riders = [],
  focusRestaurant = null,
  deliveryPin = null,
  activeRiderLocation = null,
  riderTrail = [],
  interactivePick = false,
  onPickLocation,
  heightClass = 'h-[360px]',
}) => {
  const gridLines = useMemo(() => {
    const verts = [];
    const horiz = [];
    for (let i = 1; i < 9; i++) {
      verts.push((W / 9) * i);
    }
    for (let i = 1; i < 6; i++) {
      horiz.push((H / 6) * i);
    }
    return { verts, horiz };
  }, []);

  const handleSvgClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!interactivePick || !onPickLocation) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xRatio = Math.max(0.04, Math.min(0.96, (e.clientX - rect.left) / rect.width));
    const yRatio = Math.max(0.06, Math.min(0.94, (e.clientY - rect.top) / rect.height));
    const { lat, lng } = unproject(xRatio, yRatio);
    onPickLocation(lat, lng);
  };

  const restPoint = focusRestaurant ? project(focusRestaurant.lat, focusRestaurant.lng) : null;
  const destPoint = deliveryPin ? project(deliveryPin.lat, deliveryPin.lng) : null;
  const riderPoint = activeRiderLocation ? project(activeRiderLocation.lat, activeRiderLocation.lng) : null;

  const trailPath =
    riderTrail.length > 1
      ? riderTrail
          .map((pt, i) => {
            const p = project(pt.lat, pt.lng);
            return `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`;
          })
          .join(' ')
      : '';

  const cpCenter = project(28.6139, 77.209);

  return (
    <div className="relative overflow-hidden rounded-xl border border-[#E6E1DA] bg-[#F5F2EC]">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className={`w-full ${heightClass} block select-none ${interactivePick ? 'cursor-crosshair' : ''}`}
        onClick={handleSvgClick}
        role="img"
        aria-label="New Delhi live delivery coordinate map"
      >
        {/* Base parks & blocks */}
        <rect x="0" y="0" width={W} height={H} fill="#F4F1EA" />
        <ellipse cx={cpCenter.x + 25} cy={cpCenter.y - 30} rx="92" ry="52" fill="#E6ECDF" />
        <rect x="65" y="210" width="125" height="90" rx="8" fill="#EAE6DC" />
        <rect x="520" y="245" width="145" height="105" rx="8" fill="#E6ECDF" />
        <rect x="260" y="42" width="150" height="58" rx="6" fill="#EAE6DC" />

        {/* Subtle arterial road grid */}
        {gridLines.verts.map((x) => (
          <line key={`v-${x}`} x1={x} y1={0} x2={x} y2={H} stroke="#E4DFD6" strokeWidth="1.5" />
        ))}
        {gridLines.horiz.map((y) => (
          <line key={`h-${y}`} x1={0} y1={y} x2={W} y2={y} stroke="#E4DFD6" strokeWidth="1.5" />
        ))}

        {/* Major avenues */}
        <path
          d={`M 0 ${cpCenter.y + 42} Q 240 ${cpCenter.y - 20} ${cpCenter.x} ${cpCenter.y} T ${W} ${cpCenter.y - 54}`}
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="11"
        />
        <path
          d={`M ${cpCenter.x - 160} 0 L ${cpCenter.x} ${cpCenter.y} L ${cpCenter.x + 175} ${H}`}
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="9"
        />
        <path
          d={`M 140 ${H} Q 340 245 ${cpCenter.x + 18} ${cpCenter.y} T 590 0`}
          fill="none"
          stroke="#FFFFFF"
          strokeWidth="8"
        />
        {/* Connaught roundabout */}
        <circle cx={cpCenter.x} cy={cpCenter.y} r="36" fill="none" stroke="#FFFFFF" strokeWidth="10" />
        <circle cx={cpCenter.x} cy={cpCenter.y} r="28" fill="#DCE5D1" />

        {/* Subtle neighborhood labels */}
        <text x={cpCenter.x - 42} y={cpCenter.y - 48} fontSize="10" fill="#8C8479" fontFamily="Plus Jakarta Sans, sans-serif" fontWeight="600">
          Central Delhi
        </text>
        <text x="58" y="64" fontSize="10" fill="#9A9287" fontFamily="Plus Jakarta Sans, sans-serif">
          Paharganj
        </text>
        <text x="548" y="295" fontSize="10" fill="#7D8871" fontFamily="Plus Jakarta Sans, sans-serif">
          India Gate Lawn
        </text>
        <text x="80" y="346" fontSize="10" fill="#9A9287" fontFamily="Plus Jakarta Sans, sans-serif">
          Chanakyapuri
        </text>

        {/* Planned delivery route */}
        {restPoint && destPoint && (
          <line
            x1={restPoint.x}
            y1={restPoint.y}
            x2={destPoint.x}
            y2={destPoint.y}
            stroke="#DC2626"
            strokeWidth="2.5"
            strokeDasharray="6 6"
            strokeOpacity="0.55"
          />
        )}

        {/* Active rider trail */}
        {trailPath && (
          <path d={trailPath} fill="none" stroke="#171412" strokeWidth="3" strokeLinecap="round" strokeOpacity="0.65" />
        )}

        {/* Other restaurant markers */}
        {restaurants.map((rest) => {
          const p = project(rest.latitude, rest.longitude);
          return (
            <g key={rest.id} transform={`translate(${p.x}, ${p.y})`}>
              <circle r="7" fill="#FFFFFF" stroke="#171412" strokeWidth="2" />
              <circle r="2.5" fill="#171412" />
              <text
                x="11"
                y="4"
                fontSize="10.5"
                fill="#171412"
                fontFamily="Plus Jakarta Sans, sans-serif"
                fontWeight="600"
              >
                {rest.name}
              </text>
            </g>
          );
        })}

        {/* Fleet rider markers */}
        {riders
          .filter((r) => r.lastLocation)
          .map((r) => {
            const p = project(r.lastLocation!.lat, r.lastLocation!.lng);
            return (
              <g key={r.id} transform={`translate(${p.x}, ${p.y})`}>
                <circle r="9" fill={r.online ? '#15803D' : '#6B635B'} fillOpacity="0.18" />
                <circle r="5" fill={r.online ? '#15803D' : '#6B635B'} stroke="#FFFFFF" strokeWidth="1.5" />
                <text x="10" y="3" fontSize="9.5" fill={r.online ? '#15803D' : '#6B635B'} fontFamily="JetBrains Mono, monospace">
                  {r.name || r.id}
                </text>
              </g>
            );
          })}

        {/* Focused Restaurant Pin */}
        {restPoint && focusRestaurant && (
          <g transform={`translate(${restPoint.x}, ${restPoint.y})`}>
            <circle r="13" fill="#171412" stroke="#FFFFFF" strokeWidth="2.5" />
            <text x="0" y="4" textAnchor="middle" fontSize="11" fontWeight="700" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif">
              R
            </text>
            <rect x="-56" y="-34" width="112" height="19" rx="4" fill="#171412" />
            <text x="0" y="-21" textAnchor="middle" fontSize="10" fontWeight="600" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif">
              {focusRestaurant.name.slice(0, 18)}
            </text>
          </g>
        )}

        {/* Customer Drop-off Pin */}
        {destPoint && (
          <g transform={`translate(${destPoint.x}, ${destPoint.y})`}>
            <circle r="15" fill="#DC2626" fillOpacity="0.16" />
            <circle r="10" fill="#DC2626" stroke="#FFFFFF" strokeWidth="2.5" />
            <text x="0" y="3.5" textAnchor="middle" fontSize="10" fontWeight="700" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif">
              C
            </text>
          </g>
        )}

        {/* Active Live Rider Pin */}
        {riderPoint && activeRiderLocation && (
          <g transform={`translate(${riderPoint.x}, ${riderPoint.y})`}>
            <circle r="14" fill="#15803D" fillOpacity="0.2" />
            <circle r="9" fill="#15803D" stroke="#FFFFFF" strokeWidth="2.5" />
            <text x="0" y="3.5" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#FFFFFF" fontFamily="Plus Jakarta Sans, sans-serif">
              D
            </text>
            {activeRiderLocation.label && (
              <>
                <rect x="-42" y="14" width="84" height="17" rx="4" fill="#15803D" />
                <text x="0" y="25.5" textAnchor="middle" fontSize="9" fontWeight="600" fill="#FFFFFF" fontFamily="JetBrains Mono, monospace">
                  {activeRiderLocation.label.slice(0, 14)}
                </text>
              </>
            )}
          </g>
        )}
      </svg>

      {/* Quiet bottom coordinate bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E6E1DA] bg-white px-4 py-2 text-xs text-[#6B635B]">
        <div className="flex items-center gap-4">
          <span>R Kitchen</span>
          <span aria-hidden="true">·</span>
          <span>C Drop-off</span>
          <span aria-hidden="true">·</span>
          <span>D Rider</span>
        </div>
        <div className="font-mono tabular-nums">
          {deliveryPin
            ? `${deliveryPin.lat.toFixed(4)}, ${deliveryPin.lng.toFixed(4)}`
            : interactivePick
              ? 'Click map to set drop-off pin'
              : '28.6139, 77.2090'}
        </div>
      </div>
    </div>
  );
};
