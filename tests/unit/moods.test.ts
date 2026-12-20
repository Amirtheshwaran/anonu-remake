import { MOODS } from '../../functions/src/constants';
import { AnonUConstants } from '../../src/constants/config';

it('accepts exactly the moods the app offers', () => {
  expect(MOODS).toEqual(AnonUConstants.moods.map((mood) => mood.label));
});
