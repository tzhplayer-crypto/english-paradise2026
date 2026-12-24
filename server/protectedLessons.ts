import type { Lesson, LessonPreview } from '../src/types.ts';

const MODULE_IMAGES = {
  listening: '/src/assets/images/category_listening_1797245903385.jpg',
  reading: '/src/assets/images/category_reading_1797245905255.jpg',
  speaking: '/src/assets/images/category_speaking_1797245905279.jpg',
  writing: '/src/assets/images/category_writing_1797245905576.jpg',
  grammar: '/src/assets/images/category_grammar_1797245905508.jpg',
};

export function toLessonPreview(lesson: Lesson): LessonPreview {
  return {
    id: lesson.id,
    courseId: lesson.courseId,
    module: lesson.module,
    title: lesson.title,
    levelId: lesson.levelId,
    levelName: lesson.levelName,
    order: lesson.order,
    summary: lesson.summary,
    durationMinutes: lesson.durationMinutes,
    thumbnailUrl: lesson.thumbnailUrl,
    isPopular: lesson.isPopular,
    isFreePreview: lesson.isFreePreview,
    isPublished: lesson.isPublished,
  };
}

export const PROTECTED_DEFAULT_LESSONS: Lesson[] = [
  {
    id: 'lesson_listening_urban_design',
    courseId: 'course_listening_real_world',
    module: 'listening',
    title: 'Listening to City Planners: Transit & Walkable Streets',
    levelId: 'level_intermediate',
    levelName: 'Intermediate',
    order: 1,
    summary:
      'Listen to an urban planning interview discussing how pedestrian corridors reshape neighborhood commerce and public health.',
    durationMinutes: 14,
    thumbnailUrl: MODULE_IMAGES.listening,
    audioUrl: '',
    videoUrl: '',
    downloadableDocs: [
      { title: 'Listening Worksheet & Key Vocabulary (PDF Guide)', url: '#transcript-notes', fileType: 'Guide' },
    ],
    isPopular: true,
    isPublished: true,
    contentBlocks: {
      transcript:
        "Host: Welcome back to Civic Spaces. Today we're speaking with urban architect Nora Lindholm about why mid-sized European cities are reclaiming historic avenues from through-traffic. Nora, critics often worry that pedestrian zones hurt local shopkeepers. What does the evidence actually show?\n\nNora: That's the most common misconception we encounter. In fact, when Copenhagen and Pontevedra converted central streets into shared pedestrian corridors, footfall rose by nearly thirty percent within eighteen months. People linger longer when they aren't navigating four lanes of noise. Delivery vans still enter between six and nine in the morning, so logistics remain smooth, while cafes and independent bookstores gain outdoor seating that doubles their seasonal revenue.",
      tips: [
        'Listen first without reading the transcript to grasp the main speaker stance.',
        'Notice signpost phrases such as "In fact," and "That is the most common misconception."',
        'Pay attention to specific timeframes ("within eighteen months") and percentages ("thirty percent").',
      ],
      vocabulary: [
        {
          term: 'misconception',
          partOfSpeech: 'noun',
          definition: 'A view or opinion that is incorrect because it is based on faulty thinking.',
          example: 'It is a common misconception that quieter streets reduce retail sales.',
        },
        {
          term: 'footfall',
          partOfSpeech: 'noun',
          definition: 'The number of people entering a shop or shopping area in a given period.',
          example: 'Weekend footfall increased dramatically after the plaza opened.',
        },
        {
          term: 'linger',
          partOfSpeech: 'verb',
          definition: 'To stay in a place longer than necessary because of a reluctance to leave.',
          example: 'Visitors tend to linger in shaded courtyards with seating.',
        },
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'What happened to pedestrian footfall in Copenhagen and Pontevedra after converting central streets?',
        options: [
          'It declined slightly during the first year',
          'It increased by nearly thirty percent within eighteen months',
          'It stayed unchanged while car traffic doubled',
          'It only rose on national holidays',
        ],
        correctAnswer: 'It increased by nearly thirty percent within eighteen months',
        explanation: 'Nora states explicitly that footfall rose by nearly thirty percent within eighteen months.',
      },
      {
        id: 'q2',
        type: 'true_false',
        prompt: 'Delivery vans are completely banned from the pedestrian zones at all hours.',
        options: ['True', 'False'],
        correctAnswer: 'False',
        explanation: 'Delivery vans are still permitted between 6:00 and 9:00 in the morning.',
      },
      {
        id: 'q3',
        type: 'fill_blank',
        prompt: 'Complete the sentence from the audio: "People ______ longer when they are not navigating four lanes of noise."',
        correctAnswer: 'linger',
        explanation: '"Linger" means to stay pleasantly in a place longer.',
      },
    ],
  },
  {
    id: 'lesson_listening_remote_teams',
    courseId: 'course_listening_real_world',
    module: 'listening',
    title: 'Asynchronous Team Standups Across Time Zones',
    levelId: 'level_upper_intermediate',
    levelName: 'Upper-Intermediate',
    order: 2,
    summary:
      'Analyze a product leadership briefing on how distributed teams replace status meetings with concise written and audio briefs.',
    durationMinutes: 12,
    thumbnailUrl: MODULE_IMAGES.listening,
    isPopular: false,
    isPublished: true,
    contentBlocks: {
      transcript:
        "Manager: Before we finalize Q3 planning, let's address meeting fatigue across our London, Singapore, and Toronto hubs. Starting Monday, we're moving daily standups to an asynchronous two-minute voice note posted by ten a.m. your local time. Live video calls will be reserved strictly for collaborative problem solving, design critiques, and mentorship check-ins. When you record your brief, lead with blockers first, then current milestones—never read a generic list of completed calendar items.",
      tips: [
        'Track imperative directives ("lead with blockers first").',
        'Distinguish between asynchronous updates and synchronous problem-solving calls.',
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'What should team members mention first in their asynchronous voice note?',
        options: ['Completed calendar items', 'Blockers', 'Vacation schedules', 'Q4 budgets'],
        correctAnswer: 'Blockers',
        explanation: 'The manager instructs staff to "lead with blockers first, then current milestones."',
      },
      {
        id: 'q2',
        type: 'true_false',
        prompt: 'Live video calls are completely eliminated under the new policy.',
        options: ['True', 'False'],
        correctAnswer: 'False',
        explanation: 'Live video calls are still kept for collaborative problem solving, design critiques, and mentorship.',
      },
    ],
  },
  {
    id: 'lesson_reading_deep_work',
    courseId: 'course_reading_editorial',
    module: 'reading',
    title: 'The Architecture of Attention in Digital Libraries',
    levelId: 'level_upper_intermediate',
    levelName: 'Upper-Intermediate',
    order: 1,
    summary:
      'Examine an editorial essay on how quiet physical reading spaces foster deeper comprehension than fragmented screen skimming.',
    durationMinutes: 18,
    thumbnailUrl: MODULE_IMAGES.reading,
    isPopular: true,
    isPublished: true,
    contentBlocks: {
      passage:
        "In an era defined by constant notification streams, cognitive researchers have observed a measurable shift in how adults process long-form prose. When reading on interconnected screens, the eye instinctively adopts an 'F-shaped' scanning pattern—sampling headlines, bolded fragments, and opening lines while skipping nuanced qualifications tucked inside middle paragraphs.\n\nBy contrast, deliberate slow reading on paper or distraction-free formats engages spatial memory. Readers often recall not just an argument, but whether a crucial piece of evidence appeared on the upper-left or lower-right page. Universities across Europe have responded by designing 'quiet reading rooms' devoid of power outlets or Wi-Fi repeaters, inviting students to reconstruct sustained focus as a practical academic discipline rather than a nostalgic luxury.",
      vocabulary: [
        {
          term: 'nuanced',
          partOfSpeech: 'adjective',
          definition: 'Characterized by subtle shades of meaning or expression.',
          example: 'Her essay offered a nuanced critique of economic policy.',
        },
        {
          term: 'devoid of',
          partOfSpeech: 'prepositional phrase',
          definition: 'Entirely lacking or free from something.',
          example: 'The study hall was devoid of digital distractions.',
        },
        {
          term: 'sustained',
          partOfSpeech: 'adjective',
          definition: 'Continuing for an extended period without interruption.',
          example: 'Complex novels reward sustained concentration.',
        },
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'Why does the author mention the "F-shaped" scanning pattern?',
        options: [
          'To show that digital reading improves spatial recall',
          'To illustrate how screen readers skip nuanced middle-paragraph details',
          'To prove that printed books use larger fonts',
          'To criticize university library architecture',
        ],
        correctAnswer: 'To illustrate how screen readers skip nuanced middle-paragraph details',
        explanation: 'The passage explains that F-shaped scanning samples openings while skipping middle-paragraph qualifications.',
      },
      {
        id: 'q2',
        type: 'true_false',
        prompt: 'European universities designed quiet reading rooms mainly as a nostalgic museum exhibit.',
        options: ['True', 'False'],
        correctAnswer: 'False',
        explanation: 'They designed them as a practical academic discipline rather than a nostalgic luxury.',
      },
      {
        id: 'q3',
        type: 'fill_blank',
        prompt: 'Reading on paper engages ______ memory, helping readers recall where evidence sat on a page.',
        correctAnswer: 'spatial',
        explanation: 'Paragraph 2 explicitly states that slow reading engages "spatial memory."',
      },
    ],
  },
  {
    id: 'lesson_reading_everyday_idioms',
    courseId: 'course_reading_editorial',
    module: 'reading',
    title: 'Reading Workplace Announcements & Policy Briefs',
    levelId: 'level_elementary',
    levelName: 'Elementary',
    order: 2,
    summary:
      'Practice extracting dates, responsibilities, and polite action items from clear everyday workplace notices.',
    durationMinutes: 10,
    thumbnailUrl: MODULE_IMAGES.reading,
    isPublished: true,
    contentBlocks: {
      passage:
        "Notice to All Studio Staff: The main conference room on Floor 3 will be repainted this Thursday between 9:00 a.m. and 4:00 p.m. During these hours, team meetings will relocate to Room 2B beside the courtyard. Please remove personal notebooks and chargers from the conference table by Wednesday at 5:30 p.m.",
      vocabulary: [
        {
          term: 'relocate',
          partOfSpeech: 'verb',
          definition: 'To move to a new place.',
          example: 'Our design workshop will relocate to the upstairs studio.',
        },
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'By when must staff clear their personal notebooks from the conference table?',
        options: ['Thursday at 9:00 a.m.', 'Wednesday at 5:30 p.m.', 'Thursday at 4:00 p.m.', 'Friday morning'],
        correctAnswer: 'Wednesday at 5:30 p.m.',
        explanation: 'The notice asks staff to remove items by Wednesday at 5:30 p.m.',
      },
    ],
  },
  {
    id: 'lesson_speaking_diplomatic',
    courseId: 'course_speaking_fluency',
    module: 'speaking',
    title: 'Disagreeing Politely in Professional Meetings',
    levelId: 'level_intermediate',
    levelName: 'Intermediate',
    order: 1,
    summary:
      'Learn softeners, hedging expressions, and natural intonation to challenge an idea constructively without sounding abrupt.',
    durationMinutes: 16,
    thumbnailUrl: MODULE_IMAGES.speaking,
    isPopular: true,
    isPublished: true,
    contentBlocks: {
      speakingPrompt:
        'A colleague proposes launching a new client portal two weeks early without additional testing. Respond diplomatically, acknowledging their goal while proposing a safer rollout.',
      pronunciationFocus:
        'Use falling-rising pitch on introductory phrases like "I see your point, though..." to signal collaborative disagreement rather than confrontation.',
      sampleConversation: [
        { speaker: 'Liam', line: 'If we push the launch up to Friday, we can beat our competitor to market.' },
        {
          speaker: 'Sofia',
          line: 'I appreciate the urgency, Liam, and beating them to market makes sense. My only concern is that skipping checkout testing could create support bottlenecks.',
        },
        {
          speaker: 'Liam',
          line: 'That is fair. What alternative would keep us on schedule?',
        },
        {
          speaker: 'Sofia',
          line: 'What if we release an invite-only beta on Friday for twenty pilot clients, then open full access next Wednesday?',
        },
      ],
      sampleAnswers: [
        {
          question: 'How do you soften a direct "No, that will not work"?',
          answer:
            'Replace direct refusal with acknowledgment + limitation: "That is an ambitious timeline—I wonder if we might test a pilot group first so quality stays high."',
        },
      ],
      tips: [
        'Lead with validation ("I see why...", "I appreciate...") before introducing a counterpoint.',
        'Replace "but" with "and at the same time" or "my one concern is..."',
        'Offer a concrete alternative so the conversation moves forward.',
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'Which opening phrase best conveys diplomatic disagreement in a team meeting?',
        options: [
          'You are completely wrong about this deadline.',
          'I see the benefit of launching early; my only concern is testing coverage.',
          'Stop talking and listen to my plan.',
          'Nobody agrees with Friday.',
        ],
        correctAnswer: 'I see the benefit of launching early; my only concern is testing coverage.',
        explanation: 'Acknowledging the goal before stating a specific concern keeps collaboration constructive.',
      },
    ],
  },
  {
    id: 'lesson_speaking_small_talk',
    courseId: 'course_speaking_fluency',
    module: 'speaking',
    title: 'Natural Follow-Up Questions in Everyday Conversation',
    levelId: 'level_beginner',
    levelName: 'Beginner',
    order: 2,
    summary:
      'Keep conversations flowing smoothly beyond "How are you?" with open-ended follow-up questions and warm intonation.',
    durationMinutes: 12,
    thumbnailUrl: MODULE_IMAGES.speaking,
    isPublished: true,
    contentBlocks: {
      speakingPrompt:
        'Introduce yourself to a new study partner, ask where they are joining from, and ask one open-ended follow-up question about their weekend or goals.',
      pronunciationFocus: 'Link "What about you?" smoothly as "wha-da-bou-tyou" with rising warmth on "you".',
      sampleConversation: [
        { speaker: 'Maya', line: 'Hi, I am Maya. Is this your first workshop at English Paradise?' },
        { speaker: 'Kenji', line: 'Yes, it is! I just moved here from Osaka last month.' },
        { speaker: 'Maya', line: 'Welcome! How are you finding the neighborhood so far?' },
      ],
      tips: ['Avoid yes/no dead ends by starting questions with "How", "What", or "Which".'],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'Which question best invites a detailed, open-ended response?',
        options: [
          'Do you like coffee?',
          'What brought you to this city?',
          'Are you tired?',
          'Is it Tuesday?',
        ],
        correctAnswer: 'What brought you to this city?',
        explanation: 'Open "What" questions encourage stories rather than one-word answers.',
      },
    ],
  },
  {
    id: 'lesson_writing_ielts_essay',
    courseId: 'course_writing_ielts_academic',
    module: 'writing',
    title: 'IELTS Task 2 & Academic Opinion Essay Architecture',
    levelId: 'level_upper_intermediate',
    levelName: 'Upper-Intermediate',
    order: 1,
    summary:
      'Master four-paragraph essay cohesion, clear thesis positioning, and formal lexical precision with real teacher feedback.',
    durationMinutes: 25,
    thumbnailUrl: MODULE_IMAGES.writing,
    isPopular: true,
    isPublished: true,
    contentBlocks: {
      writingType: 'ielts',
      writingPrompt:
        'Some educators argue that university curricula should prioritize practical vocational training over theoretical humanities. To what extent do you agree or disagree? Write 220–300 words supporting your position with clear reasoning and examples.',
      writingStructure: [
        {
          step: '01. Introduction (40–50 words)',
          guidance: 'Paraphrase the prompt context in 1–2 neutral sentences, then state a clear, specific thesis position.',
        },
        {
          step: '02. Body Paragraph 1 — Core Argument (85–100 words)',
          guidance: 'Open with a focused topic sentence, explain the mechanism ("why"), and illustrate with a concrete example.',
        },
        {
          step: '03. Body Paragraph 2 — Counterbalance / Second Pillar (85–100 words)',
          guidance: 'Address the complementary role of analytical humanities or career readiness and tie back to your thesis.',
        },
        {
          step: '04. Conclusion (30–40 words)',
          guidance: 'Synthesize your key insight without introducing brand-new arguments.',
        },
      ],
      sampleEssay:
        "Modern universities face growing pressure to align degree programs directly with rapidly evolving labor markets. While practical vocational skills undeniably ease graduates' transition into technical roles, I largely disagree with replacing theoretical humanities, as balanced higher education requires both applied competence and critical inquiry.\n\nOn the one hand, hands-on training equips students with immediately deployable capabilities. Engineering internships, clinical rotations, and software studio courses bridge the gap between textbook theory and workplace execution, reducing early-career onboarding friction for employers and boosting graduate confidence.\n\nNevertheless, sidelining humanities disciplines such as ethics, history, and rhetoric would weaken long-term adaptability. Technical tools become obsolete within a decade, whereas analytical reading, persuasive writing, and ethical judgment enable professionals to navigate unfamiliar crises and lead diverse teams responsibly.\n\nIn conclusion, universities serve students best not by sacrificing theory for training, but by integrating practical apprenticeships with foundational humanities inquiry.",
      vocabulary: [
        {
          term: 'deployable',
          partOfSpeech: 'adjective',
          definition: 'Ready to be put to immediate practical use.',
          example: 'Apprenticeships build deployable workplace skills.',
        },
        {
          term: 'sidelining',
          partOfSpeech: 'gerund / verb',
          definition: 'Removing from the center of attention or influence.',
          example: 'Sidelining foundational research narrows future innovation.',
        },
      ],
      grammarSupport: [
        'Concessive clauses: "While X is true, Y remains essential..."',
        'Participle clauses for conciseness: "...reducing early-career friction."',
        'Contrastive linking: "Nevertheless," / "By contrast,"',
      ],
      tips: [
        'State your exact stance in paragraph one; do not wait until the conclusion.',
        'Keep one central idea per body paragraph.',
        'Avoid conversational contractions ("don\'t", "can\'t") in academic tasks.',
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'What is the primary purpose of the first sentence in a body paragraph?',
        options: [
          'To introduce a famous quotation',
          'To state the single controlling idea of that paragraph',
          'To summarize the entire essay conclusion',
          'To list five unrelated statistics',
        ],
        correctAnswer: 'To state the single controlling idea of that paragraph',
        explanation: 'A crisp topic sentence anchors paragraph unity and coherence.',
      },
    ],
  },
  {
    id: 'lesson_writing_executive_email',
    courseId: 'course_writing_ielts_academic',
    module: 'writing',
    title: 'Persuasive Business Email & Formal Letter Writing',
    levelId: 'level_intermediate',
    levelName: 'Intermediate',
    order: 2,
    summary:
      'Write concise, polite, high-clarity professional emails for client proposals, schedule adjustments, and formal requests.',
    durationMinutes: 18,
    thumbnailUrl: MODULE_IMAGES.writing,
    isPublished: true,
    contentBlocks: {
      writingType: 'email',
      writingPrompt:
        'Write a professional email (130–180 words) to an international partner proposing a revised project delivery date, explaining the reason transparently, and outlining two concrete next steps.',
      writingStructure: [
        { step: '01. Actionable Subject Line', guidance: 'Include project name and core topic in under 8 words.' },
        { step: '02. Warm Greeting & Purpose First', guidance: 'State why you are writing in the very first sentence.' },
        { step: '03. Transparent Rationale & Solution', guidance: 'Present the adjustment calmly with concrete dates.' },
        { step: '04. Clear Call to Action & Sign-Off', guidance: 'Ask for confirmation by a specific day.' },
      ],
      sampleEssay:
        "Subject: Revised Delivery Schedule — Autumn Curriculum Portal\n\nDear Elena,\n\nI hope your week is going well. I am writing to share an update regarding our target handover date for the Autumn Curriculum Portal.\n\nDuring final accessibility testing yesterday, our team identified two layout adjustments needed for mobile tablet users. To ensure the platform launches without friction for your instructors, we propose moving the full handover from Tuesday, October 14 to Thursday, October 16.\n\nNext steps:\n1. We will share the updated staging preview by tomorrow at 3:00 p.m. GMT.\n2. Your team can review and confirm final sign-off by Wednesday morning.\n\nPlease let me know if Thursday, October 16 works with your internal announcement schedule.\n\nWarm regards,\nDaniel Park",
      grammarSupport: [
        'Polite indirect requests: "Please let me know if..."',
        'Purpose infinitives: "To ensure the platform launches smoothly..."',
      ],
      tips: ['Keep paragraphs under 3 lines for effortless mobile skimming.'],
    },
    exercises: [
      {
        id: 'q1',
        type: 'true_false',
        prompt: 'In formal business emails, you should hide the main request until the very last paragraph.',
        options: ['True', 'False'],
        correctAnswer: 'False',
        explanation: 'Effective workplace emails state their purpose in the opening lines.',
      },
    ],
  },
  {
    id: 'lesson_grammar_perfect_aspect',
    courseId: 'course_grammar_precision',
    module: 'grammar',
    title: 'Present Perfect vs. Past Simple in Real Contexts',
    levelId: 'level_intermediate',
    levelName: 'Intermediate',
    order: 1,
    summary:
      'Stop second-guessing "I have finished" vs. "I finished" using clear timeline anchors and authentic workplace examples.',
    durationMinutes: 15,
    thumbnailUrl: MODULE_IMAGES.grammar,
    isPopular: true,
    isPublished: true,
    contentBlocks: {
      grammarRuleTitle: 'Connecting Past Action to the Present Moment',
      grammarExplanation:
        'Use the Past Simple (verb + -ed / irregular past) when an action belongs to a finished, specific time period (yesterday, in 2022, last quarter). Use the Present Perfect (have/has + past participle) when the exact time is unspecified, the time period is still open (this week, so far), or the past event has a direct result right now.',
      grammarExamples: [
        {
          sentence: 'We launched the mobile guide in March.',
          note: 'Past Simple — "in March" is a finished time marker.',
        },
        {
          sentence: 'We have enrolled 420 students this semester.',
          note: 'Present Perfect — "this semester" is still ongoing.',
        },
        {
          sentence: 'Have you reviewed the updated rubric yet?',
          note: 'Present Perfect — asking about life/work experience up to now.',
        },
      ],
      tips: [
        'Spot finished time markers ("ago", "last year", "when I was at university") -> always Past Simple.',
        'Spot open markers ("already", "yet", "since 2024", "over the past decade") -> Present Perfect.',
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'Choose the accurate sentence:',
        options: [
          'She has joined our London team two years ago.',
          'She joined our London team two years ago.',
          'She joins our London team two years ago.',
          'She was join our London team two years ago.',
        ],
        correctAnswer: 'She joined our London team two years ago.',
        explanation: '"Two years ago" is a finished time marker, requiring Past Simple.',
      },
      {
        id: 'q2',
        type: 'fill_blank',
        prompt: 'Complete with the correct auxiliary: "Our writers ______ published twelve essays so far this month."',
        correctAnswer: 'have',
        explanation: '"So far this month" is an unfinished period with plural subject "writers" -> have.',
      },
    ],
  },
  {
    id: 'lesson_grammar_conditionals',
    courseId: 'course_grammar_precision',
    module: 'grammar',
    title: 'Second & Third Conditionals for Hypothetical Reasoning',
    levelId: 'level_upper_intermediate',
    levelName: 'Upper-Intermediate',
    order: 2,
    summary:
      'Express unreal present scenarios, strategic trade-offs, and past reflection accurately in essays and interviews.',
    durationMinutes: 16,
    thumbnailUrl: MODULE_IMAGES.grammar,
    isPublished: true,
    contentBlocks: {
      grammarRuleTitle: 'Unreal Present (2nd) vs. Unreal Past (3rd)',
      grammarExplanation:
        'Second Conditional (If + past simple, would + base verb) imagines an unlikely or unreal present/future scenario. Third Conditional (If + past perfect, would have + past participle) evaluates how a different past decision would have changed a past outcome.',
      grammarExamples: [
        {
          sentence: 'If every school funded debate clubs, students would practice persuasion earlier.',
          note: '2nd Conditional — hypothetical policy idea.',
        },
        {
          sentence: 'If we had checked the audio feed earlier, the webinar would have started on time.',
          note: '3rd Conditional — reflecting on a past event that cannot be changed.',
        },
      ],
    },
    exercises: [
      {
        id: 'q1',
        type: 'multiple_choice',
        prompt: 'Complete the 3rd conditional: "If Maya ______ more time, she would have revised the conclusion."',
        options: ['has', 'had', 'had had', 'would have'],
        correctAnswer: 'had had',
        explanation: '3rd conditional if-clause uses Past Perfect (had + past participle "had").',
      },
    ],
  },
];

export const PROTECTED_LESSON_PREVIEWS: LessonPreview[] = PROTECTED_DEFAULT_LESSONS.map(toLessonPreview);
