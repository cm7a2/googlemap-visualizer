import {
  Bike,
  Bus,
  Car,
  Compass,
  Footprints,
  Plane,
  Ship,
  TrainFront,
} from 'lucide-react';
import type { TransportMode } from '../types/timeline';

interface TransportIconProps {
  mode: TransportMode;
  size?: number;
}

export function TransportIcon({ mode, size = 18 }: TransportIconProps) {
  switch (mode) {
    case 'walk':
      return <Footprints size={size} aria-hidden="true" />;
    case 'train':
      return <TrainFront size={size} aria-hidden="true" />;
    case 'car':
      return <Car size={size} aria-hidden="true" />;
    case 'bus':
      return <Bus size={size} aria-hidden="true" />;
    case 'bicycle':
      return <Bike size={size} aria-hidden="true" />;
    case 'flight':
      return <Plane size={size} aria-hidden="true" />;
    case 'ferry':
      return <Ship size={size} aria-hidden="true" />;
    default:
      return <Compass size={size} aria-hidden="true" />;
  }
}
