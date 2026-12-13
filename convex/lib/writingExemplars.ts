/**
 * Calibration examples for the writing traits' placement prompt: one piece of
 * on-demand writing per grade, K–8, each at the level that meets its grade's
 * writing standards, mistakes included (competencyPrompts.ts →
 * buildPlacementUserMessage). The misspellings and slips are deliberate.
 *
 * Why they exist: without them the scorer compresses the scale. On 27 cases of
 * published writing labeled by grade (Dec 2026), it placed work meeting grades
 * 6–8 about 1.2 grades low, because it reads a grade's descriptor as a
 * flawless bar. These examples cut that to about 0.7, and work within one
 * grade of its label went from 65% to 82%. They leave K–2 over-placed by
 * about 0.9.
 *
 * Clean room: one writer described nine published grade-level samples as
 * specs (length, development, source use, exact error counts, no wording or
 * plot), and a second writer who never saw the samples wrote these on new
 * topics from the specs. The texts are original to this repo. They scored the
 * cases as well as the published samples did.
 *
 * Changing any text re-places every writing trait (the text is part of
 * placementRubricText); re-run the calibration before shipping one.
 */

export interface WritingExemplar {
  /** The grade the piece meets (0 = kindergarten). It reads grade + 1.0. */
  grade: number;
  textType: "narrative" | "informative" | "opinion";
  task: string;
  text: string;
}

export const WRITING_EXEMPLARS: readonly WritingExemplar[] = [
  {
    grade: 0,
    textType: "narrative",
    task: "Look at the picture and write a story about what is going on. (Picture: a child at the edge of a pond reaching toward a toy sailboat that has drifted out of reach.)",
    text: "The boy was triing ot git the bot bcoz the boTe driftid in the Lak. tow frogs gumpD toe hep. sone Et kaem. the boy was hom wit it.",
  },
  {
    grade: 1,
    textType: "informative",
    task: "How can you stay safe when you ride a bike?",
    text: "How can you stay safe when you ride a bike?\n\nwe ride bikes every day! To ride your bike safe never take the helmet of your hed. if a garaj is opening donit ride by. if we didint we would all crash our bikes.",
  },
  {
    grade: 2,
    textType: "narrative",
    task: "Look at the picture and write a story about what is going on. (Picture: a painting of children building a sandcastle on a beach while a big wave rolls toward it.)",
    text: "ones upon a tiem there was a crab name Shelly it was Shellys frst day at Ms. roses Class she was worried nobody would play wiht her the teacher said evey kid has to bild a sand Castle but Shelly was not scared any more she startit to Dig a Castle by the water two kids wantit to help her cuz her Castle was super Big the kids names were sam an lilY Shelly rlzd they were nice Shelly was weally happee she was ecsited to play with them the Castle was done and then they wet home",
  },
  {
    grade: 3,
    textType: "opinion",
    task: "Which is the better way to get to school, riding a bike or taking the bus? (You heard two short articles about it read aloud. Give your opinion and your reasons.)",
    text: "Don't you like to ride your Bike? I'd rather ride bike's. For one thing bike's are faster then the bus you'l just hop on and go rite away. Bike's make you egsercise more. You recieve fresh air and feel free on bike's when the wind blows thru your hair. Bike's aren't even that expensev and almost every boddy nows how to ride one. It's also way more fun. So if you like ridding bikes you should's grab your helmet and ride to scool all by your self on Wensday!",
  },
  {
    grade: 4,
    textType: "informative",
    task: "How can you get a good night's sleep?",
    text: "Sleep is one of the most important things in life some times people do not get enough sleep. Your body and brain, need sleep to recharge. Without sleep, your body has no energy. Then it will make you feels sleepy. You will not be able to focus in class. That is a problem because your grades will go down. How can you get a good night's sleep?\n\nOne way you can get good sleep is to have a sleep schedule. A sleep schedule gives your body a normail time to sleep. This is better because you fall asleep faster and sleep longer. Good sleep also make your musceles grow extremly fast.\n\nAnother way you can get good sleep is when you are lieing in bed, put away your electronic devices like phones, tablets and computers and do not look at them. The blue light effects your melatonen and tricks it into thinking it is not time to sleep yet. One more ways you can get good sleep skip soda in the afternon.\n\nMy family turns off all the lights at 8:30 so you can fall asleep easier. Sleep is the most important thing you can do for your body because sleep recharges everything. As I said, sleep is the most important thing in the whole world. So if you are reading this in bed, put it down and go to sleep immediatly.",
  },
  {
    grade: 5,
    textType: "narrative",
    task: "Look at the picture and write a story about what is going on. (Picture: a painting of an old fisherman and two children standing on a dock beside a small boat with a torn sail.)",
    text: "\"How is Grandpa going to fish now?\" Nora thought as she stared at the torn sail flapping in the wind. Last night a storm had shredded the old canvas sail into long ribbons. Without the sail, Grandpa couldn't go fishing, so he was going to sell the Seagull which he had owned for forty years. Nora hesetated for a second but she new she had to do something. She ran down the dock to get everybody. First eli, then jada and then Marco her cousin. When they were all sitting on the dock Nora crossed her arms like a teacher. \"Ok, you guys, I'll get straight to the point,\" she said. \"Grandpa needs a new sail or he has to sell the boat.\" \"We could have a bake sail, We can wash boats at the marina to,\" Eli and Jada said. Marco said he would make posters because his handwriting was the best. Suddenly Nora felt her stomach drop. She had forgotten that tomorrow she was flying to Ohio to spend the summer with her dad. Even though she wanted to help more than anything she could not stay because the tickets were already bought. It felt like getting zapped by an electric fence. She looks at the ribbons of sail and swallowed hard. They were already making there plans but she wouldn't be there to help. Will you guys write to me? Yes every single day. Nora will you come back? Of course I will. On the plane she felt sad but told her self she would come back when ever she could. In Ohio the days seemed to go on forever. Nora was homesick and definately missed the gulls and the salty air. But now it was the end of August when Grandpa called. You won't believe it a businessmen from the city read about the Seagull in his newspaper he paid for a new sail and it's even better than the old one! After she hung up Nora jumped for happiness, and back home Eli, Jada and Marco were probalby jumping too.",
  },
  {
    grade: 6,
    textType: "opinion",
    task: "Should your school switch to a four-day school week? Write a letter to your principal, teachers and parents giving your opinion. Support it with evidence from three texts (an article about a district that tried a four-day week, a research summary about learning time, and an opinion piece from a parents' group) and with what you already know.",
    text: "Dear Principal, Teachers and Parents,\n\nFor a few weeks now the school board, the PTA and a lot of families have been discussing whether our school should switch to the \"Four-Day School Week Plan\" next year. I have thought about it a lot and I don't think that it would be a good idea for our school or our students. I understand that the people who want the plan have some good points, and a long weekend with no school does sound really nice. Here are my reasons.\n\nOne reason that I do not think we should switch to the \"Four-Day School Week Plan\" is because with school five days a week it's easier for students to keep up with their homework. For example, if you have five days to finish a project, we can work on it a little every night instead of cramming all of our homework into four nights and staying up late. Also, a three-day weekend is a long time to be away from class, and I always forget how to do my homework way more after a long weekend then after a normal one. So having our homework spread out over five days is much more manageable for students than having all of our homework crammed into four long days.\n\nAnother reason I don't believe that the \"Four-Day School Week Plan\" would be beneficial is because every school day would have to be longer. In the article \"Fridays Off in Pine Valley,\" it says that when Pine Valley's schools switched to four days, the school day got an hour longer. That means kids would be sitting in class over seven hours a day and nobody can concentrate or participate for that long. Kids need time after school to go outside and participate in sports so their brains can rest. The afternoon is the most valuable part of a kid's day because that is when they have fun. Some people say that a four-day week saves money and gives families more time together. But I'm eleven years old and I've learned off my cousins that most parents still work on Fridays and that kids who stay home alone mostly play video games instead of homework. So obviously, a longer school day is not the answer.\n\nThe last reason I don't think we should switch is that longer days wouldn't leave enough time to participate in after-school activities. Right now my Homework and gymnastics already takes up most of my afternoon. I participate in gymnastics four days a week and practice starts at 4:30 so I'd miss warm-ups if school ended later. I could never give up gymnastics! Gymnastics is my life! I also like reading, watching my favorite shows and pretty much everything else, but longer days would turn me into a zombie-like kid. This might seem like a bad reason and some people may choose to use Fridays for other things and that's okay. But for me, having time for the things I love matters a lot more then having Fridays off, that's just how I feel.\n\nAll in all, I don't think we should switch to a four-day week because five days is better for homework and learning.\n\nSincerely yours,",
  },
  {
    grade: 7,
    textType: "informative",
    task: "Based on the three texts, how did building the transcontinental railroad affect the people who worked on it and lived along its route? Support your answer with evidence from the texts. (Texts: a short story about a family in a railroad work camp, a poem in the voice of a homesteader near the new line, and an informational article about the government's railroad act and land grants.)",
    text: "Building the transcontinental railroad affected the people who worked on it and lived along it in many ways. To begin with the main thing this essay is about is that it made life hard.\n\nMany people who worked on or lived near the railroad went through hardship. Money was a big problem because people worked long hours just to make ends meet. The work was hard and the wages people got were not abundant, not even sufficient. With no money people couldn't obtain food, without food they couldn't keep working. In the story \"The Lantern at Camp Nine\" a famly lives in a leaky tent at a work camp. The father worked on the tracks all day and coming home too tired to eat. Not only did the father work hard, but his daughter Wen had to work too. She ended up washing clothes for other workers to earn extra money. For instance in the poem \"Smoke on the Prairie the speaker is a homesteader living next to the new line. The trains scared off the buffalo and engine sparks set the grass on fire, the speaker lost a whole field of wheat. The speaker asked the railroad company for help, but instead the company kept their money. No wheat meant no money, so no seeds, so no food for the winter. People like the speaker had to struggal with minimal suport from anyone. In the article \"Rails Across a Nation\" it explains how the government regulated the railroad. President Lincon signed the PRA in 1862 to connect the country after The Civil War. The PRA gave the companies ____ for every mile of track they laid, sometimes $16,000 a mile. The RLG also gave the companies land next to the tracks and lets them sell it. The companies ended up selling the land settlers to make a big profit. The HSP let families obtain 160 acres if they farmed it five years 'till it was theirs. Lincoln wanted lots of people moveing west, wich is what happened.\n\nIn the end, the railroad made people work hard, lose their land and look for help they didn't get. Lincon and the Government gave some help but it only covered the basics, if this happened again would people get any more help.",
  },
  {
    grade: 8,
    textType: "narrative",
    task: "Write a narrative about one small moment during the London Blitz of 1940 and how it changed one person. Choose one situation: a night in an Underground shelter, a child being sent to the countryside, a fire watcher on a rooftop, or a family returning to a damaged street. You have read an article about the Blitz and looked at photographs from it.",
    text: "A cold drop of water fell from the tunnel's ceiling onto my neck. All around me, families were huddled together along the platform at Liverpool Street. The thud of the bombs above turned to a quiet roar. The chatter of the crowd turned to soft murmurs. I let my mind wander, and eventually my mind wandered far from the station.\n\nFor four months now, it's been just me, Mum and the twins. Papa was taken to a camp on the Isle of Man in June because the government decided a man named Fischer might be a spy. Since then I've looked after the twins while Mum works nights at the laundry. I've walked up and down Commercial Road asking for work but every shopkeeper hears our name and shakes his head. The boys on our street call us Jerries, and I am ashamed to walk past them. We've lived on bread and dripping in our two damp rooms because there's never enough butter. I couldnt do one thing to change it. I looked at the twins asleep in front of me, their faces were so peaceful. I was so very tired.\n\nAnother cold drop landed on my neck and pulled me into my thoughts again. Sometimes Mum spent whole days at the town hall searching for news about Papa's camp coming home with nothing. The families around us had their fathers at least with them. An old man beside us is reading a newspaper while a mother murmured to her baby. I pondered about how I could have helped more. Maybe if I'd found a job, Mum wouldn't have to work nights. As if I hadn't tried but I had. I thought this is really unfair. I couldnt do one thing to change it. I wanted to be angry but yet my anger slowly turned into sadness.\n\nMy thoughts stopped when the twins Hans and Lotte began to stir beside me. Lotte sat up, rubbed her eyes and tugged on my sleeve with a sleepy grin.\n\n\"I'm starving to death, Sis, when can we go home now?\"\n\nShe didn't know that our home might not be standing in the morning and for a second I envied her. She was only worried about breakfast while I was worried about everything. \"Soon Lotte,\" I whispered.",
  },
];
