import { bash, filesOf, say } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('trail-log');

export const trailLog: Project = {
  name: 'trail-log',
  saved: [
    {
      name: 'Elevation gain is twice as high as on the sign',
      model: 'anthropic/claude-opus-5-6', thinking: 'high', daysAgo: 3, time: '19:48', context: 48_000,
      parts: [{
        user: 'My hike yesterday shows 1,310 m of climbing. The sign at the trailhead says 640 m. What are we doing wrong?',
        steps: [
          read('TrailLog/Elevation.swift', { thinking: 'Summing every small rise turns sensor noise into climbing. Check the threshold.' }),
          bash('swift run replay ~/hikes/2026-12-18.gpx --thresholds 0,1,3,5', 'threshold   gain\n      0 m   1310 m\n      1 m    902 m\n      3 m    655 m\n      5 m    618 m'),
          say('We count the noise. Standing still, the altitude jumps up and down by a metre or two, and every jump up was added as climbing.\n\nA climb now counts only once it passes **3 metres**:\n\n| Threshold | Climbing |\n| ---: | ---: |\n| none | 1,310 m |\n| 1 m | 902 m |\n| **3 m** | **655 m** |\n| 5 m | 618 m |\n\nThat is within 3% of the sign, and small hills still count.'),
        ],
      }, { user: 'should old hikes be recalculated?', steps: [say('Yes. The app keeps every recorded point, so it can recalculate all hikes at the first launch after the update. For your 214 hikes that takes about two seconds.')] }],
    },
    {
      model: 'anthropic/claude-sonnet-5-6', thinking: 'medium', daysAgo: 10, time: '20:20', context: 37_000,
      parts: [{
        user: 'recording a hike drains the battery, 40% in 3 hours. ideas?',
        steps: [
          read('TrailLog/HikeRecorder.swift'),
          say('The recorder asks for the best accuracy the whole time, even while you eat lunch. In order of effect:\n\n1. **Pause when you stop moving.** `liveUpdates` reports when the phone is stationary\n2. **Use `.fitness`** instead of `.automotiveNavigation`, which is made for a phone on a charger\n3. **Save every 30 seconds** instead of after every point\n\nI expect about **12 to 15%** for three hours after the first two.'),
        ],
      }, { user: 'do 1 and 2', steps: [
        bash('xcodebuild test -scheme TrailLog -quiet', 'Test Suite \'All tests\' passed.\n\t Executed 38 tests, with 0 failures in 2.914 seconds'),
        say('Both are in. Take it on a real hike before the release, because the simulator cannot measure battery use.'),
      ] }],
    },
    {
      model: 'google/gemini-4-neon', thinking: 'low', daysAgo: 24, time: '18:05', context: 21_000,
      parts: [{
        user: 'color the route on the map by steepness',
        steps: [
          read('TrailLog/HikeMapView.swift'),
          say('The route is now drawn in short pieces, from green (flat) through orange to red (steeper than 20%). I smoothed the slope over 50 metres, because the colors flickered without it.'),
        ],
      }, { user: 'beautiful', steps: [say('It also works for hikes you recorded before.')] }],
    },
  ],
  live: [],
};
