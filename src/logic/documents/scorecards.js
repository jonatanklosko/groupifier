import pdfMake from './pdfmake';
import { flatMap, sortBy, chunk, times, sum, uniq } from '../utils';
import {
  parseActivityCode,
  groupActivitiesByRound,
  hasDistributedAttempts,
  roomByActivity,
  stageByActivity,
  competitorsRegisteredForAnEventWithoutGroups,
  parentActivityByGroup,
} from '../activities';
import { eventNameById } from '../events';
import {
  cutoffToString,
  timeLimitToString,
  cumulativeRoundsToString,
} from '../formatters';
import {
  getExpectedCompetitorsByRound,
  competitorsForRound,
} from '../competitors';
import { getExtensionData, getScrambleCheckerRule } from '../wcif-extensions';
import { pdfName, getImageDataUrl } from './pdf-utils';
import { sortedGroupActivitiesWithSize } from '../groups';
import { getAssignment, hasAssignment } from '../assignments';
import { translation } from '../translations';

/* See: https://github.com/bpampuch/pdfmake/blob/3da11bd8148b190808b06f7bc27883102bf82917/src/standardPageSizes.js#L10 */
const scorecardPaperSizeInfos = {
  a4: {
    pageWidth: 595.28,
    pageHeight: 841.89,
    scorecardsPerRow: 2,
    scorecardsPerPage: 4,
    horizontalMargin: 15,
    verticalMargin: 15,
  },
  a6: {
    pageWidth: 297.64,
    pageHeight: 419.53,
    scorecardsPerRow: 1,
    scorecardsPerPage: 1,
    horizontalMargin: 15,
    verticalMargin: 15,
  },
  letter: {
    pageWidth: 612.0,
    pageHeight: 792.0,
    scorecardsPerRow: 2,
    scorecardsPerPage: 4,
    horizontalMargin: 15,
    verticalMargin: 10,
  },
};

// Note: the current scorecards are not really applicable to h2h, but
// we include the format below for completeness, so it doesn't crash.
const maxAttemptCountByFormat = {
  '1': 1,
  '2': 2,
  '3': 3,
  '5': 5,
  m: 3,
  a: 5,
  h: 5,
};

export const downloadScorecards = (wcif, rounds, rooms, stages, language) => {
  const { scorecardsBackgroundUrl, scorecardPaperSize } = getExtensionData(
    'CompetitionConfig',
    wcif
  );
  getImageDataUrl(scorecardsBackgroundUrl).then(imageData => {
    const pdfDefinition = scorecardsPdfDefinition(
      scorecards(wcif, rounds, rooms, stages, language),
      imageData,
      scorecardPaperSize
    );
    pdfMake.createPdf(pdfDefinition).download(`${wcif.id}-scorecards.pdf`);
  });
};

export const downloadEmptyScorecardsForPersons = (
  wcif,
  selectedPersons,
  language = 'en'
) => {
  const personsWithoutGroups = competitorsRegisteredForAnEventWithoutGroups(
    wcif
  );
  const filteredPersonsWithoutGroups = personsWithoutGroups.filter(
    ({ person }) => selectedPersons.includes(person.wcaUserId)
  );
  const { scorecardsBackgroundUrl, scorecardPaperSize } = getExtensionData(
    'CompetitionConfig',
    wcif
  );

  getImageDataUrl(scorecardsBackgroundUrl).then(imageData => {
    const pdfDefinition = scorecardsPdfDefinition(
      emptyScorecardsForPersons(wcif, filteredPersonsWithoutGroups, language),
      imageData,
      scorecardPaperSize
    );
    pdfMake
      .createPdf(pdfDefinition)
      .download(`${wcif.id}-missing-scorecards.pdf`);
  });
};

const prepareScorecardsPages = (cards, scorecardsPerPage, scorecardOrder) => {
  const scorecardsOnLastPage = cards.length % scorecardsPerPage;

  if (scorecardsOnLastPage !== 0 && scorecardOrder !== 'stacked') {
    cards = cards.concat(
      times(scorecardsPerPage - scorecardsOnLastPage, () => ({}))
    );
  }

  if (scorecardOrder === 'stacked') {
    if (scorecardsOnLastPage !== 0) {
      cards = cards.concat(
        times(scorecardsPerPage - scorecardsOnLastPage, () => ({}))
      );
    }
    cards = cards
      .map((card, idx) => ({ overallNumber: idx, card }))
      .sort((a, b) => {
        const sectionA = a.overallNumber % (cards.length / scorecardsPerPage);
        const sectionB = b.overallNumber % (cards.length / scorecardsPerPage);
        if (sectionA !== sectionB) return sectionA - sectionB;
        return a.overallNumber - b.overallNumber;
      })
      .map(({ card }) => card);
  }

  return cards;
};

export const emptyScorecardsForPersons = (
  wcif,
  personsWithoutGroups,
  language = 'en'
) => {
  const {
    localNamesFirst,
    printOneName,
    scorecardPaperSize,
    scorecardOrder,
  } = getExtensionData('CompetitionConfig', wcif);

  const { scorecardsPerPage } = scorecardPaperSizeInfos[scorecardPaperSize];

  let cards = flatMap(personsWithoutGroups, ({ person, eventIds }) =>
    flatMap(eventIds, eventId => {
      const round = wcif.events
        .find(e => e.id === eventId)
        .rounds.find(r => r.id === `${eventId}-r1`);
      const roundFormat = round.format;
      const attemptCount = maxAttemptCountByFormat[roundFormat];

      const card = scorecard({
        competitionName: wcif.shortName,
        activityCode: `${eventId}-r1`,
        attemptCount,
        round,
        competitor: person,
        localNamesFirst,
        printOneName,
        scorecardPaperSize,
        language,
        printScrambleCheckerBox: shouldPrintScrambleChecker(
          person,
          round,
          wcif
        ),
      });

      return card ? [card] : [];
    })
  );

  return prepareScorecardsPages(cards, scorecardsPerPage, scorecardOrder);
};

export const downloadCustomScorecards = (wcif, sections, language = 'en') => {
  const { scorecardsBackgroundUrl, scorecardPaperSize } = getExtensionData(
    'CompetitionConfig',
    wcif
  );
  getImageDataUrl(scorecardsBackgroundUrl).then(imageData => {
    const pdfDefinition = scorecardsPdfDefinition(
      customScorecards(wcif, sections, language),
      imageData,
      scorecardPaperSize
    );
    pdfMake
      .createPdf(pdfDefinition)
      .download(`${wcif.id}-custom-scorecards.pdf`);
  });
};

const customScorecards = (wcif, sections, language) => {
  const {
    localNamesFirst,
    printOneName,
    scorecardPaperSize,
    scorecardOrder,
  } = getExtensionData('CompetitionConfig', wcif);

  const { scorecardsPerPage } = scorecardPaperSizeInfos[scorecardPaperSize];

  let cardNumber = 1;
  const cards = flatMap(sections, section => {
    const {
      eventId,
      customEventName,
      roundNumber,
      groupNumber,
      attemptCount,
      competitors,
      timeLimit: sectionTimeLimit,
      cutoff: sectionCutoff,
    } = section;

    let round = null;
    let effectiveAttemptCount = attemptCount;
    let activityCode;
    let eventNameOverride = null;

    if (eventId) {
      const wcifEvent = wcif.events.find(e => e.id === eventId);
      round = wcifEvent
        ? wcifEvent.rounds.find(r => r.id === `${eventId}-r${roundNumber}`)
        : null;
      if (round) effectiveAttemptCount = maxAttemptCountByFormat[round.format];
      activityCode = `${eventId}-r${roundNumber}-g${groupNumber}`;
    } else {
      eventNameOverride = customEventName || 'Custom';
      activityCode = `custom-r${roundNumber}-g${groupNumber}`;
      if (sectionTimeLimit || sectionCutoff) {
        round = {
          cutoff: sectionCutoff || null,
          timeLimit: sectionTimeLimit || null,
        };
      }
    }

    return competitors.map(competitor =>
      scorecard({
        scorecardNumber: cardNumber++,
        competitionName: wcif.shortName,
        activityCode,
        round,
        attemptCount: effectiveAttemptCount,
        competitor,
        localNamesFirst,
        printOneName,
        scorecardPaperSize,
        language,
        printScrambleCheckerBox: false,
        eventNameOverride,
      })
    );
  });

  return prepareScorecardsPages(cards, scorecardsPerPage, scorecardOrder);
};

export const downloadBlankScorecards = (wcif, language) => {
  const { scorecardsBackgroundUrl, scorecardPaperSize } = getExtensionData(
    'CompetitionConfig',
    wcif
  );
  getImageDataUrl(scorecardsBackgroundUrl).then(imageData => {
    const pdfDefinition = scorecardsPdfDefinition(
      blankScorecards(wcif, language),
      imageData,
      scorecardPaperSize
    );
    pdfMake
      .createPdf(pdfDefinition)
      .download(`${wcif.id}-blank-scorecards.pdf`);
  });
};

const scorecardsPdfDefinition = (
  scorecardList,
  imageData,
  scorecardPaperSize
) => {
  const {
    pageWidth,
    pageHeight,
    scorecardsPerRow,
    scorecardsPerPage,
    horizontalMargin,
    verticalMargin,
  } = scorecardPaperSizeInfos[scorecardPaperSize];
  const imagePositions = [
    /* Determined empirically to fit results table. */
    { x: 60, y: 170 },
    { x: 360, y: 170 },
    { x: 60, y: 590 },
    { x: 360, y: 590 },
  ].slice(0, scorecardsPerPage);
  const cutLines =
    scorecardsPerPage === 4
      ? {
          canvas: [
            cutLine({
              x1: horizontalMargin,
              y1: pageHeight / 2,
              x2: pageWidth - horizontalMargin,
              y2: pageHeight / 2,
            }),
            cutLine({
              x1: pageWidth / 2,
              y1: verticalMargin,
              x2: pageWidth / 2,
              y2: pageHeight - verticalMargin,
            }),
          ],
        }
      : {};

  return {
    background: [
      ...(imageData === null
        ? []
        : imagePositions.map(absolutePosition => ({
            absolutePosition,
            image: imageData,
            width: 200,
            height: 200,
          }))),
      cutLines,
    ],
    pageSize: { width: pageWidth, height: pageHeight },
    pageMargins: [horizontalMargin, verticalMargin],
    content: {
      layout: {
        /* Outer margin is done using pageMargins, we use padding for the remaining inner margins. */
        paddingLeft: i => (i % scorecardsPerRow === 0 ? 0 : horizontalMargin),
        paddingRight: i =>
          i % scorecardsPerRow === scorecardsPerRow - 1 ? 0 : horizontalMargin,
        paddingTop: i => (i % scorecardsPerRow === 0 ? 0 : verticalMargin),
        paddingBottom: i =>
          i % scorecardsPerRow === scorecardsPerRow - 1 ? 0 : verticalMargin,
        /* Get rid of borders. */
        hLineWidth: () => 0,
        vLineWidth: () => 0,
      },
      table: {
        widths: Array(scorecardsPerRow).fill('*'),
        heights: pageHeight / scorecardsPerRow - 2 * verticalMargin,
        dontBreakRows: true,
        body: chunk(scorecardList, scorecardsPerRow),
      },
    },
  };
};

const cutLine = properties => ({
  ...properties,
  type: 'line',
  lineWidth: 0.1,
  dash: { length: 10 },
  lineColor: '#888888',
});

export const scorecards = (wcif, rounds, rooms, stages, language) => {
  const {
    localNamesFirst,
    printOneName,
    scorecardPaperSize,
    scorecardOrder,
    printScorecardsCoverSheets,
  } = getExtensionData('CompetitionConfig', wcif);

  const { scorecardsPerPage } = scorecardPaperSizeInfos[scorecardPaperSize];

  let cards = flatMap(rounds, round => {
    const groupsWithCompetitors = groupActivitiesWithCompetitors(
      wcif,
      round.id
    ).filter(([groupActivity, _]) => {
      const stage = stageByActivity(wcif, groupActivity.id);
      return stage
        ? stages.includes(stage)
        : rooms.includes(roomByActivity(wcif, groupActivity.id));
    });

    let scorecardNumber = sum(
      groupsWithCompetitors.map(
        ([_, competitorsWithStation]) => competitorsWithStation.length
      )
    );

    return flatMap(
      groupsWithCompetitors,
      ([groupActivity, competitorsWithStation]) => {
        const { featuredCompetitorWcaUserIds = [] } =
          getExtensionData('ActivityConfig', groupActivity) || {};

        const { printStations } =
          getExtensionData(
            'ActivityConfig',
            parentActivityByGroup(wcif, groupActivity)
          ) || {};

        let scorecardInGroupNumber = competitorsWithStation.length;

        const groupCoverSheet = printScorecardsCoverSheets
          ? coverSheet({
              competitionName: wcif.shortName,
              activityCode: groupActivity.activityCode,
              numberOfScorecards: competitorsWithStation.length,
              room: roomByActivity(wcif, groupActivity.id),
              stage: stageByActivity(wcif, groupActivity.id),
            })
          : null;

        const groupScorecards = competitorsWithStation.map(
          ([competitor, stationNumber]) =>
            scorecard({
              scorecardNumber: scorecardNumber--,
              stationNumber: stationNumber || scorecardInGroupNumber--,
              competitionName: wcif.shortName,
              activityCode: groupActivity.activityCode,
              round,
              attemptCount: maxAttemptCountByFormat[round.format],
              competitor,
              localNamesFirst,
              printOneName,
              printStations:
                !!stationNumber || (!competitor.registrantId && printStations),
              scorecardPaperSize,
              featured: featuredCompetitorWcaUserIds.includes(
                competitor.wcaUserId
              ),
              language: language,
              printScrambleCheckerBox: shouldPrintScrambleChecker(
                competitor,
                round,
                wcif
              ),
            })
        );

        if (groupCoverSheet) {
          groupScorecards.unshift(groupCoverSheet);
        }

        const scorecardsOnLastPage = groupScorecards.length % scorecardsPerPage;
        return scorecardsOnLastPage === 0 || scorecardOrder === 'stacked'
          ? groupScorecards
          : groupScorecards.concat(
              times(scorecardsPerPage - scorecardsOnLastPage, () => ({}))
            );
      }
    );
  });

  return prepareScorecardsPages(cards, scorecardsPerPage, scorecardOrder);
};

const shouldPrintScrambleChecker = (competitor, round, wcif) => {
  const { eventId } = round ? parseActivityCode(round.id) : {};
  const competitionConfig = getExtensionData('CompetitionConfig', wcif);
  const {
    printScrambleCheckerForFinalRounds,
    scrambleCheckerCompetitors,
  } = competitionConfig;
  const printScrambleCheckerRule = getScrambleCheckerRule(competitionConfig);
  if (['555', '666', '777', 'minx'].includes(eventId)) {
    return false;
  }
  if (
    printScrambleCheckerRule === 'manual' &&
    competitor &&
    ((scrambleCheckerCompetitors || {})[eventId] || []).includes(
      competitor.registrantId
    )
  ) {
    return true;
  }
  if (printScrambleCheckerRule === 'top-ranked') {
    const singlePersonalBest = competitor.personalBests?.find(
      personalBest =>
        personalBest.eventId === eventId && personalBest.type === 'single'
    );
    const averagePersonalBest = competitor.personalBests?.find(
      personalBest =>
        personalBest.eventId === eventId && personalBest.type === 'average'
    );
    if (
      (singlePersonalBest && singlePersonalBest.worldRanking <= 50) ||
      (averagePersonalBest &&
        (averagePersonalBest.worldRanking <= 50 ||
          (averagePersonalBest.nationalRanking <= 15 &&
            averagePersonalBest.nationalRanking > 0)))
    ) {
      return true;
    }
  }
  if (printScrambleCheckerForFinalRounds && isFinal(round, wcif)) {
    return true;
  }

  return false;
};

const isFinal = (round, wcif) => {
  const { eventId, roundNumber } = parseActivityCode(round.id);
  const event = wcif.events.find(event => event.id === eventId);
  return roundNumber === event.rounds.length;
};

const groupActivitiesWithCompetitors = (wcif, roundId) => {
  const sortedGroupActivities = hasDistributedAttempts(roundId)
    ? groupActivitiesByRound(wcif, roundId)
        /* Don't duplicate scorecards for each attempt.  */
        .filter(
          ({ activityCode }) =>
            parseActivityCode(activityCode).attemptNumber === 1
        )
    : sortBy(
        groupActivitiesByRound(wcif, roundId),
        ({ activityCode }) => parseActivityCode(activityCode).groupNumber
      );
  const sortedCompetitors = competitorsForRound(wcif, roundId);
  const competitorOrderByRegistrantId = new Map(
    (sortedCompetitors || []).map((competitor, index) => [
      competitor.registrantId,
      index,
    ])
  );
  const assignedCompetitorsByGroup = sortedGroupActivities.map(
    groupActivity => [
      groupActivity,
      wcif.persons
        .filter(competitor =>
          hasAssignment(competitor, groupActivity.id, 'competitor')
        )
        .map(competitor => [
          competitor,
          getAssignment(competitor, groupActivity.id, 'competitor'),
        ])
        .sort(([competitorA, assignmentA], [competitorB, assignmentB]) => {
          const orderA =
            competitorOrderByRegistrantId.get(competitorA.registrantId) ??
            Number.MAX_SAFE_INTEGER;
          const orderB =
            competitorOrderByRegistrantId.get(competitorB.registrantId) ??
            Number.MAX_SAFE_INTEGER;
          if (orderA !== orderB) return orderA - orderB;
          const stationA = assignmentA.stationNumber ?? Number.MAX_SAFE_INTEGER;
          const stationB = assignmentB.stationNumber ?? Number.MAX_SAFE_INTEGER;
          if (stationA !== stationB) return stationA - stationB;
          return competitorA.name.localeCompare(competitorB.name);
        })
        .map(([competitor, assignment]) => [
          competitor,
          assignment.stationNumber,
        ]),
    ]
  );

  if (
    assignedCompetitorsByGroup.some(
      ([_, competitorsWithStation]) => competitorsWithStation.length > 0
    )
  ) {
    return assignedCompetitorsByGroup;
  }

  if (sortedCompetitors) {
    return sortedGroupActivities.map(groupActivity => [
      groupActivity,
      sortedCompetitors
        .filter(competitor =>
          hasAssignment(competitor, groupActivity.id, 'competitor')
        )
        .map(competitor => [
          competitor,
          getAssignment(competitor, groupActivity.id, 'competitor')
            .stationNumber,
        ]),
    ]);
  }

  /* If competitors for this round are not known yet, generate nameless scorecards. */
  const expectedCompetitorCount = getExpectedCompetitorsByRound(wcif)[roundId]
    .length;
  const groupsWithSize = hasDistributedAttempts(roundId)
    ? [[groupActivitiesByRound(wcif, roundId)[0], expectedCompetitorCount]]
    : sortedGroupActivitiesWithSize(wcif, roundId, expectedCompetitorCount);
  return groupsWithSize.map(([groupActivity, size]) => [
    groupActivity,
    times(size, () => [{ name: null, registrantId: null }, null]),
  ]);
};

const blankScorecards = (wcif, language) => {
  const attemptCounts = flatMap(
    wcif.events.filter(event => event.id !== '333fm'),
    event => event.rounds
  ).map(round => maxAttemptCountByFormat[round.format]);
  const {
    scorecardPaperSize,
    printScrambleCheckerForBlankScorecards,
  } = getExtensionData('CompetitionConfig', wcif);
  const { scorecardsPerPage } = scorecardPaperSizeInfos[scorecardPaperSize];
  return flatMap(uniq(attemptCounts), attemptCount =>
    times(scorecardsPerPage, () =>
      scorecard({
        competitionName: wcif.shortName,
        attemptCount,
        scorecardPaperSize,
        language: language,
        printScrambleCheckerBox: printScrambleCheckerForBlankScorecards,
      })
    )
  );
};

const scorecard = ({
  scorecardNumber,
  stationNumber,
  competitionName,
  activityCode,
  round,
  attemptCount = 5,
  competitor = { name: null, registrantId: null, wcaId: null },
  localNamesFirst = false,
  printOneName = false,
  printStations = false,
  scorecardPaperSize,
  featured = false,
  language = 'en',
  printScrambleCheckerBox,
  eventNameOverride = null,
}) => {
  const defaultTranslationData = translation('en');
  const translationData = translation(language);
  const translationFont = fontForLanguage(language);

  const t = (...keys) => {
    const [phrase, defaultPhrase] = keys.reduce(
      ([data1, data2], key) => [data1[key], data2[key]],
      [translationData, defaultTranslationData]
    );

    return phrase || defaultPhrase;
  };

  const { eventId, roundNumber, groupNumber } = activityCode
    ? parseActivityCode(activityCode)
    : {};
  const { cutoff, timeLimit } = round || {};
  const displayEventName =
    eventNameOverride || (eventId ? t('eventName', eventId) : null);
  const cumulativeRoundsString = timeLimit
    ? cumulativeRoundsToString(timeLimit)
    : null;
  const {
    pageWidth,
    scorecardsPerRow,
    horizontalMargin,
  } = scorecardPaperSizeInfos[scorecardPaperSize];
  const scorecardWidth = pageWidth / scorecardsPerRow - 2 * horizontalMargin;

  return [
    {
      fontSize: 10,
      columns: [
        {
          text: scorecardNumber && `${scorecardNumber}`,
          alignment: 'left',
        },
        featured
          ? {
              text: '★',
              font: 'WenQuanYiZenHei', // Roboto (default) does not support unicode icons like ★
              alignment: 'right',
            }
          : {},
      ],
    },
    {
      text: competitionName,
      bold: true,
      fontSize: 15,
      margin: [0, 0, 0, 10],
      alignment: 'center',
    },
    {
      margin: [25, 0, 0, 0],
      table: {
        widths: ['*', 30, 30, ...(printStations ? [30] : [])],
        body: [
          columnLabels([
            { text: t('eventLabel'), font: translationFont },
            { text: t('round'), alignment: 'center', font: translationFont },
            { text: t('group'), alignment: 'center', font: translationFont },
            ...(printStations
              ? [
                  {
                    text: t('station'),
                    alignment: 'center',
                    font: translationFont,
                  },
                ]
              : []),
          ]),
          [
            displayEventName
              ? { text: displayEventName, font: translationFont }
              : ' ',
            { text: roundNumber, alignment: 'center' },
            { text: groupNumber, alignment: 'center' },
            ...(printStations
              ? [{ text: stationNumber, alignment: 'center' }]
              : []),
          ],
        ],
      },
    },
    {
      margin: [25, 0, 0, 0],
      table: {
        widths: [30, '*'],
        body: [
          columnLabels([
            { text: t('id'), font: translationFont },
            [
              {
                text: t('name'),
                alignment: 'left',
                width: 'auto',
                font: translationFont,
              },
              {
                text:
                  competitor.wcaId ||
                  // registrantId null means manually entered name, not a registered new competitor
                  (competitor.name && competitor.registrantId != null
                    ? t('newCompetitor')
                    : ' '),
                  (competitor.countryIso2 ? ` | ${competitor.countryIso2}` : ``),  
                alignment: 'right',
                font: translationFont,
              },
            ],
          ]),
          [
            { text: competitor.registrantId || ' ', alignment: 'center' },
            {
              text: pdfName(competitor.name || ' ', {
                swapLatinWithLocalNames: localNamesFirst,
                short: printOneName,
              }),
              maxHeight: 20 /* See: https://github.com/bpampuch/pdfmake/issues/264#issuecomment-108347567 */,
            },
          ],
        ],
      },
    },
    {
      margin: [0, 10, 0, 0],
      table: {
        widths: [
          16,
          25,
          ...(printScrambleCheckerBox ? [25] : []),
          '*',
          25,
          25,
        ] /* Note: 16 (width) + 4 + 4 (defult left and right padding) + 1 (left border) = 25 */,
        body: [
          columnLabels(
            [
              '',
              { text: t('scr'), font: translationFont },
              ...(printScrambleCheckerBox
                ? [{ text: t('check'), font: translationFont }]
                : []),
              { text: t('result'), font: translationFont },
              { text: t('judge'), font: translationFont },
              { text: t('comp'), font: translationFont },
            ],
            {
              alignment: 'center',
            }
          ),
          ...attemptRows(
            cutoff,
            attemptCount,
            scorecardWidth,
            printScrambleCheckerBox
          ),
          [
            {
              text: t('extra') + ' (' + t('delegateInitials') + ' _______)',
              ...noBorder,
              colSpan: 5 + printScrambleCheckerBox,
              margin: [0, 1],
              fontSize: 10,
              font: translationFont,
            },
          ],
          attemptRow('_', printScrambleCheckerBox),
          [
            {
              text: '',
              ...noBorder,
              colSpan: 5 + printScrambleCheckerBox,
              margin: [0, 1],
            },
          ],
        ],
      },
    },
    {
      fontSize: 10,
      columns: [
        cutoff
          ? {
              text: `${t('cutoff')}: ${cutoffToString(cutoff, eventId)}`,
              alignment: 'center',
              font: translationFont,
            }
          : {},
        timeLimit
          ? {
              alignment: 'center',
              stack: [
                {
                  text: `${t('timeLimit')}: ${timeLimitToString(timeLimit, {
                    totalText: t('total'),
                  })}`,
                  font: translationFont,
                },
                ...(cumulativeRoundsString
                  ? [
                      {
                        text: `(${cumulativeRoundsString})`,
                        fontSize: 7,
                        font: translationFont,
                      },
                    ]
                  : []),
              ],
            }
          : {},
      ],
    },
  ];
};

const coverSheet = ({
  competitionName,
  activityCode,
  numberOfScorecards,
  room,
  stage,
}) => {
  const { eventId, roundNumber, groupNumber } = activityCode
    ? parseActivityCode(activityCode)
    : {};

  return [
    {
      text: competitionName,
      bold: true,
      fontSize: 15,
      margin: [0, 6],
      alignment: 'center',
    },
    {
      text: `${eventNameById(eventId)} Round ${roundNumber}`,
      fontSize: 15,
      margin: [0, 6],
      alignment: 'center',
    },
    {
      text: `Group ${groupNumber} (${stage?.name || room.name})`,
      fontSize: 15,
      margin: [0, 6],
      alignment: 'center',
    },
    {
      text: '-------------------- FOR DELEGATE --------------------',
      alignment: 'center',
      margin: [0, 6],
    },
    {
      text: [
        '1. Bundled all ',
        { text: numberOfScorecards, bold: true },
        ' scorecards ',
        { text: '□', font: 'WenQuanYiZenHei' },
      ],
      fontSize: 10,
      alignment: 'left',
      margin: [20, 6, 0, 6],
    },
    {
      text: [
        '2. Checked for missing signatures ',
        { text: '□', font: 'WenQuanYiZenHei' },
      ],
      fontSize: 10,
      font: 'WenQuanYiZenHei',
      alignment: 'left',
      margin: [20, 6, 0, 6],
    },
    {
      text: '3. Number of scorecards with incidents: ______',
      fontSize: 10,
      margin: [20, 6, 0, 6],
    },
    initialsField('Delegate'),
    {
      text: '-------------------- FOR DATA ENTRY --------------------',
      alignment: 'center',
      margin: [0, 6],
    },
    {
      text: '4. Results entered by Scoretaker',
      fontSize: 10,
      margin: [20, 6, 0, 6],
    },
    initialsField('Scoretaker'),
    {
      text: '5. Incidents logged by Delegate',
      fontSize: 10,
      margin: [20, 6, 0, 6],
    },
    initialsField('Delegate'),
    {
      text: '6. Results checked by Delegate',
      fontSize: 10,
      margin: [20, 6, 0, 6],
    },
    initialsField('Delegate'),
  ];
};

const initialsField = person => ({
  text: [{ text: `${person} initials`, bold: true }, ' ______'],
  alignment: 'center',
  fontSize: 10,
});

const columnLabels = (labels, style = {}) =>
  labels.map(label => ({
    ...style,
    ...noBorder,
    fontSize: 9,
    ...(Array.isArray(label) ? { columns: label } : { text: label }),
  }));

const attemptRows = (
  cutoff,
  attemptCount,
  scorecardWidth,
  printScrambleChecker
) =>
  times(attemptCount, attemptIndex =>
    attemptRow(attemptIndex + 1, printScrambleChecker)
  ).reduce(
    (rows, attemptRow, attemptIndex) =>
      attemptIndex + 1 === attemptCount
        ? [...rows, attemptRow]
        : [
            ...rows,
            attemptRow,
            attemptsSeparator(
              cutoff && attemptIndex + 1 === cutoff.numberOfAttempts,
              scorecardWidth,
              printScrambleChecker
            ),
          ],
    []
  );

const attemptsSeparator = (
  cutoffLine,
  scorecardWidth,
  printScrambleChecker
) => [
  {
    ...noBorder,
    colSpan: 5 + printScrambleChecker,
    margin: [0, 1],
    columns: !cutoffLine
      ? []
      : [
          {
            canvas: [
              {
                type: 'line',
                x1: 0,
                y1: 0,
                x2: scorecardWidth,
                y2: 0,
                dash: { length: 5 },
              },
            ],
          },
        ],
  },
];

const attemptRow = (attemptNumber, needsScrambleChecker) => [
  {
    text: attemptNumber,
    ...noBorder,
    fontSize: 20,
    bold: true,
    alignment: 'center',
  },
  {},
  ...(needsScrambleChecker ? [{}] : []),
  {},
  {},
  {},
];

const noBorder = { border: [false, false, false, false] };

const fontForLanguage = language => {
  if (language === 'cn' || language === 'zh') {
    return 'WenQuanYiZenHei';
  }
  return 'Roboto';
};
