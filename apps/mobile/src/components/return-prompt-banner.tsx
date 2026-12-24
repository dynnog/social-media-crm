import { PLATFORM_LABELS } from '@social-crm/core/client';
import { View } from 'react-native';
import { returnTracker, useReturnQuestion, type Visit } from '../lib/interaction-return';
import { useConfirmVisit } from '../lib/queries';
import { useColors } from '../lib/theme';
import { Button, Row, Txt } from './ui';

function Question({ visit }: { visit: Visit }) {
  const colors = useColors();
  const confirm = useConfirmVisit(returnTracker.clear);
  const name = visit.contact?.displayName ?? visit.name;
  return (
    <View
      accessibilityRole="alert"
      style={{
        gap: 8,
        padding: 14,
        borderBottomWidth: 1,
        borderColor: colors.accent,
        backgroundColor: colors.own,
      }}
    >
      <Txt bold>Mark as interacted?</Txt>
      <Txt>
        {confirm.isError
          ? `Couldn't log it. ${confirm.error.message}`
          : `Did you reply to ${name} on ${PLATFORM_LABELS[visit.platform]}?`}
      </Txt>
      <Row>
        <Button
          label={confirm.isPending ? 'Logging…' : 'Yes, mark it'}
          variant="primary"
          disabled={confirm.isPending}
          onPress={() => confirm.mutate(visit)}
        />
        <Button label="No" spokenLabel="No, dismiss" onPress={returnTracker.clear} />
      </Row>
    </View>
  );
}

/** Asks once, after the user comes back from a social network that they went to from here. */
export function ReturnPromptBanner() {
  const visit = useReturnQuestion();
  return visit && <Question visit={visit} />;
}
