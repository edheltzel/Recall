/** Words that say how something is phrased, not what it is about. */
export const STOP_WORDS: ReadonlySet<string> = new Set(
  ('a about all also an and any are as at be been but by can could did do does for from get had has have how i if in ' +
    'into is it its just let make me my need not of on or our please should so some than that the their them then ' +
    'there these they this those to up us use used using was we were what when where which who why will with would you your')
    .split(' ')
);
