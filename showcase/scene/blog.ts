import { bash, filesOf, say } from '../scene.ts';
import type { Project } from '../scene.ts';

const { read } = filesOf('blog');

export const blog: Project = {
  name: 'blog',
  saved: [
    {
      model: 'anthropic/claude-opus-5-6', thinking: 'medium', daysAgo: 5, time: '21:40', context: 24_000,
      parts: [{
        user: 'Read my post about backups like a stranger would. Where do you lose interest?',
        steps: [
          read('content/posts/backups-you-can-restore.md'),
          say('The first sentence is great: *"A backup that nobody has restored is a guess."* Don\'t touch it.\n\nI lose interest in the second section. It explains how the tool works before I know why you chose it. Two suggestions:\n\n1. Start that section with **the time a restore failed**. You mention it only at the end, and it is the best story in the post\n2. Move the configuration to the end, for people who want to copy it'),
        ],
      }, { user: 'ouch, but you\'re right. I\'ll rewrite it', steps: [say('Happy to read the next version.')] }],
    },
    {
      name: 'Pages load slowly from Australia',
      model: 'anthropic/claude-haiku-5-5', thinking: 'low', daysAgo: 18, time: '12:25', context: 18_000,
      parts: [{
        user: 'a reader in sydney says the blog takes 5 seconds to load',
        steps: [
          bash('du -h static/images/* | sort -rh | head -3', '4.1M\tstatic/images/rack.png\n2.8M\tstatic/images/closet.png\n1.9M\tstatic/images/cables.png'),
          say('It\'s the photos: the home page loads **8.8 MB** of PNG files. As AVIF at the size they are shown, the same three photos take **240 KB** together.'),
        ],
      }, { user: 'convert them', steps: [say('Converted. The home page went from 8.9 MB to **310 KB**.')] }],
    },
  ],
  live: [
    {
      user: 'Turn my notes in the small queues draft into an opening paragraph',
      steps: [
        read('content/posts/small-queues.md', { thinking: 'Three notes: a big queue hides the problem, blocking is fine, and the numbers. Open with the concrete failure instead of the general rule.', text: 'I\'ll read the draft first.' }),
        say(`Here is an opening that starts with what happened:

> Every evening, the service that stores my sensor readings ran out of memory and died. The obvious fix was a bigger queue, and it would have worked, for about a week. What actually fixed it was a *smaller* one. When it is full, the service simply stops taking new readings, and the message broker is happy to hold on to them for a minute. Memory went from over a gigabyte to forty megabytes.

It uses your first two notes and leaves the numbers for the chart. If you want it shorter, cut the sentence that begins with "When it is full".`),
      ],
    },
  ],
};
