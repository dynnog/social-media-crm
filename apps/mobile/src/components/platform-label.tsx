import Ionicons from '@expo/vector-icons/Ionicons';
import { PLATFORM_LABELS, type Platform } from '@social-crm/core/client';
import { useColors, type Colors } from '../lib/theme';
import { Row, Txt } from './ui';

const COLORS: Partial<Record<Platform, keyof Colors>> = { instagram: 'instagram', facebook: 'facebook' };

export function PlatformLabel({ platform, text }: { platform: Platform; text?: string }) {
  const colors = useColors();
  return (
    <Row style={{ gap: 6 }}>
      <Ionicons name={`logo-${platform}`} size={16} color={colors[COLORS[platform] ?? 'ink']} />
      <Txt size="small" bold>
        {text ?? PLATFORM_LABELS[platform]}
      </Txt>
    </Row>
  );
}
