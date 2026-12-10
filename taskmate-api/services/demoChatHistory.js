// DEMO ONLY: a scripted conversation shown in the FitFlow Demo group's chat, as if the group had been
// planned and created with the chatbot. It is shown whenever that chat starts empty (each new
// connection), and only for the group set in DEMO_CHAT_GROUP_ID (default: the local FitFlow Demo
// group). DEMO_CHAT_GROUP_ID=off turns it off.

const DEFAULT_GROUP_ID = '5f23bc57-a64a-40ff-9d6e-3d7e83e68dd4';
const GROUP_NAME = 'FitFlow Demo';

const demoGroupKey = () => {
    const value = process.env.DEMO_CHAT_GROUP_ID;
    if (value === 'off') return null;
    return String(value || DEFAULT_GROUP_ID).toLowerCase();
};

const BRIEF = [
    "## 📋 Here's what I understood",
    '',
    '- **Project:** FitFlow, a platform for gym members to find and book classes',
    '- **For:** Gym members, coaches and gym staff',
    '- **First version:** Class search and booking, waitlist when a class is full, booking payments with validations, booking history, class reminders',
    '- **Later:** Refunds, notification templates, public beta',
    '- **Platform:** web app backed by microservices',
    '- **Technologies:** React, Node.js services (users, bookings, notifications) behind an API gateway, PostgreSQL, Terraform on AWS',
    '- **Deadline:** 4 weeks',
    '- **Team:** 5 people',
    '- **Decided for you:** _Roles: Backend, Frontend, Data, DevOps and QA; deployment on AWS EC2 with Terraform_',
    '',
    '---',
    "Does this look right? Reply **yes** and I'll create the tasks, or tell me what to change.",
].join('\n');

const PLAN = [
    `## ✅ Project Plan Ready: **${GROUP_NAME}**`,
    '',
    "Your complete project plan has been generated. Here's the summary:",
    '',
    '| Detail | Info |',
    '| --- | --- |',
    '| 📋 Total Tasks | **12** tasks across all milestones |',
    '| 🏁 Milestones | **6** phases |',
    '| 🛠️ Tech Stack | React, Node.js, PostgreSQL, Terraform, AWS |',
    '',
    '### 👥 Team Roles',
    '**Backend**, **Data**, **DevOps**, **Frontend**, **QA**',
    '',
    '### 📅 Timeline',
    '| Milestone | Target Date | Description |',
    '| --- | --- | --- |',
    '| Servicios base | 2026-11-21 | Users and bookings services, data model and API gateway |',
    '| Pagos y validaciones | 2026-11-26 | Booking payments, age validation and rate limits |',
    '| Search and waitlist | 2026-12-03 | Class search endpoint, class detail and waitlist |',
    '| Plantillas notificación | 2026-12-08 | Reminder and confirmation templates in the notifications service |',
    '| Despliegue AWS | 2026-12-12 | Terraform on EC2, backups and load tests |',
    '| Public beta | 2026-12-17 | Booking history, refunds and the public launch |',
    '',
    '---',
    'Would you like me to **save this plan** to your workspace? Type **yes** to confirm or **no** to make changes.',
].join('\n');

// [type, content, minutes after the start]. The group itself was created on 2026-11-19 at 15:16 UTC.
const SCRIPT = [
    ['user', 'I want to build an app for my gym so members can find classes and book them', 0],
    ['assistant', 'Great idea! A booking platform fits a gym well. Two things to shape the first version:\n\n'
        + '1. **Who will use it?** Only members, or also coaches and staff who manage the classes?\n'
        + '2. **What must the first version do?** I would suggest class search, booking with a waitlist when a class is full, and payments.', 1],
    ['user', 'members, coaches and staff. search, booking, waitlist, payments and booking history. reminders before the class would be nice too', 3],
    ['assistant', 'Good scope. For a booking system with payments and reminders I would recommend:\n\n'
        + '- **Frontend:** React web app.\n'
        + '- **Backend:** small Node.js services (users, bookings, notifications) behind an API gateway, so payments and reminders can scale on their own.\n'
        + '- **Database:** PostgreSQL, since bookings and payments need transactions.\n\n'
        + 'How much time do you have, and how many people are on the team?', 4],
    ['user', 'sounds good. 5 people, 4 weeks. deploy it on AWS, you decide the rest', 6],
    ['assistant', BRIEF, 7],
    ['user', 'add refunds and notification templates for later, then go ahead', 9],
    ['assistant', BRIEF, 10],
    ['user', 'yes', 11],
    ['assistant', PLAN, 12],
    ['user', 'yes, save it', 13],
];

const START = Date.UTC(2026, 10, 19, 15, 3);

// demoChatHistory(historyKey) → the scripted messages for the demo group's chat, or [] for any other chat.
const demoChatHistory = (historyKey) => {
    const key = demoGroupKey();
    if (!key || historyKey !== key) return [];
    const messages = SCRIPT.map(([type, content, minutes]) => ({ type, content, timestamp: new Date(START + minutes * 60000) }));
    messages.push({
        type: 'system',
        event: 'project_created',
        content: `Project "${GROUP_NAME}" created`,
        groupId: key.toUpperCase(),
        groupName: GROUP_NAME,
        filled: false,
        timestamp: new Date(START + 13 * 60000),
    });
    return messages;
};

module.exports = { demoChatHistory };
