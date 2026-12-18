export interface PageHelpContent {
  title: string
  purpose: string
  tasks: string[]
  gettingStarted: string
  important: string[]
}

export const pageHelp = {
  dashboard: {
    title: 'Dashboard',
    purpose: 'Get an overview of admissions progress for one admission cycle. A cycle is the admissions period you are working on, such as a particular school year.',
    tasks: ['See how many submissions have been received, prepared for processing, and reviewed.', 'Compare progress across applications and review stages to see where work is waiting.', 'Check recent background work and outstanding data issues to decide what needs attention next.'],
    gettingStarted: 'Choose an admission cycle at the top of the page, then review the totals and application summaries. Use the navigation menu to open the page where you want to take action.',
    important: ['This is a summary of information already available in this system. Viewing the dashboard does not refresh data from Submittable or change submissions.', 'If information looks out of date, check the Jobs page for the latest data refresh and processing results.']
  },
  submissions: {
    title: 'Submissions',
    purpose: 'Find individual applicants and inspect the information this system has collected about their submissions.',
    tasks: ['Filter by admission cycle and application, or search for a submission.', 'Open a submission to review its details, prepared application fields, labels, and review information.', 'Run an address catchment lookup for a submission to check the school-area information available for it.'],
    gettingStarted: 'Select the cycle and, if needed, an application. Search for the applicant and open their submission to see more detail.',
    important: ['This page shows the information held by this system; it is not a replacement for the original application in Submittable.', 'An address lookup updates catchment information. It does not make an admissions decision.', 'Open for editing lists only initial applications confirmed editable by the latest extraction. Refreshing the list does not fetch live source data; run submission extraction followed by form response mapping to update it and restore prepared applicant fields. Closure removes a row but does not verify requested documents.', 'Reminder messages go to the Submittable submitter, not a mapped email override. Preview and explicitly confirm individual or selected-row bulk sends. Counts cover this feature only; sent does not mean delivered or read. Review uncertain delivery or audit failures before sending again.']
  },
  validation: {
    title: 'Data Validation',
    purpose: 'Find information that may be missing, inconsistent, or otherwise needs attention before it can be used confidently in admissions processing.',
    tasks: ['Filter issues by cycle, application, severity, and whether they are still open.', 'Search the issue list and read the explanation of each problem.', 'Mark an issue resolved after you have investigated and addressed it.'],
    gettingStarted: 'Choose a cycle and start with open errors, then review warnings and informational notices. Use the submission information to investigate the underlying problem.',
    important: ['Marking an issue resolved records that it has been dealt with; it does not correct the original application answer.', 'Use Run validation on the Jobs page to check the currently available information again.']
  },
  jobs: {
    title: 'Jobs',
    purpose: 'Start and monitor work that runs in the background, such as bringing in application information or checking it for problems.',
    tasks: ['Refresh the available projects, forms, stages, and labels from Submittable with Metadata sync.', 'Bring in submissions with Submission extraction, then prepare their answers for use throughout the app with Form response mapping.', 'Run data validation, address catchment lookups, or score compilation.', 'Refresh review completion for a cycle or application, and inspect job status, progress, results, and errors.'],
    gettingStarted: 'Choose the correct admission cycle before starting work. For initial setup, refresh metadata, configure applications and field mappings, then extract submissions and map their responses. Open a job’s details to check its outcome.',
    important: ['Starting work queues a background job; it may not finish immediately. Check for completion or errors before relying on its results.', 'The review-completion dry run evaluates the information without saving the completion records used by routing. Batch size controls how much work is processed together, not which applicants are eligible.']
  },
  scheduler: {
    title: 'Job Scheduler',
    purpose: 'Configure multiple daily chains of background jobs for the active admission cycle.',
    tasks: ['Create a named chain and select its Detroit-local time.', 'Select jobs and reorder them while preserving dependencies.', 'Monitor queued runs, inspect partial results and review held external actions.'],
    gettingStarted: 'Create a chain, select jobs, check the order and external-effect warnings, then enable and save. Mapping requires extraction; routing requires review-completion refresh. Catchment precedes validation when both are selected.',
    important: ['Chains queue in due order and run sequentially per cycle. Pausing does not cancel queued or active runs; manual jobs can still overlap.', 'Routing can be omitted. Live routing and essay workflows can modify Submittable submissions. Review external actions before releasing a hold.', 'Schedules use America/Detroit including DST, run once per local date, and do not replay missed prior days. Score compilation and uploaded-file jobs are not schedulable.']
  },
  essays: {
    title: 'Essays',
    purpose: 'Manage the essay-review workflow and follow reviewer progress for the selected admission cycle.',
    tasks: ['See essay review progress, reviewer activity, and scoring summaries.', 'Begin Scoring refreshes data, moves submissions with required unfinished essay reviews into the essay stage, and updates essay labels.', 'Update Scoring refreshes data and updates essay labels without moving submissions.', 'Finish Scoring refreshes data and labels, then moves submissions currently in the essay stage to their earliest required unfinished stage.', 'Clear Assignments removes each reviewer’s Submittable assignment on submissions where their essay review is already complete, so remaining assignments show only outstanding work.', 'Download the available Excel export for the scoring job.'],
    gettingStarted: 'Select a cycle and check that an essay review stage is configured. Review the current progress before choosing a scoring action, and read its confirmation carefully.',
    important: ['Scoring actions run in the background and can update labels in Submittable. Begin Scoring and Finish Scoring can also move submissions between stages.', 'Clear Assignments writes to Submittable and only touches completed reviews; reviewers keep assignments on submissions they have not finished.', 'These controls manage the review workflow; they are not buttons for entering an individual reviewer’s essay score.']
  },
  hspt: {
    title: 'HSPT Upload & Matching',
    purpose: 'Bring High School Placement Test (HSPT) results into the system and connect each result to the correct applicant.',
    tasks: ['Upload one or more CSV result files, review the proposed import, and confirm it.', 'Search by name or date of birth and filter linked, unlinked, rejected, or needs-review results.', 'Inspect a suggested applicant match and accept or reject it, individually or for selected rows in Needs Review.', 'Search for an applicant to link manually, or remove an incorrect link.'],
    gettingStarted: 'Select the admission cycle, upload the CSV files, and review the preview before confirming. Then work through Needs Review and Unlinked results.',
    important: ['A suggested match is not proof that the test belongs to that applicant. Compare identifying details before accepting it.', 'Rejecting a match is about the test-to-applicant connection, not an admissions rejection. Confirming an import saves results; accepting or removing links changes which applicant those results belong to.']
  },
  hsptSubmissions: {
    title: 'HSPT Submission Linking',
    purpose: 'Check which applicants in the 9th Grade and Current High School applications have a linked HSPT result, and link results from the submission side.',
    tasks: ['Filter submissions by linked status, application, or DPSCD students.', 'Search by applicant name, date of birth, student number, or submission ID.', 'Select Find result on an unlinked submission to see unlinked test results ranked by name and date-of-birth similarity, then link one.', 'Unlink an incorrect result from a linked submission.'],
    gettingStarted: 'Select the admission cycle, then filter to Unlinked to work through submissions missing a test result. Open Find result and compare the ranked candidates before linking.',
    important: ['The DPSCD column requires the application DPSCD answer to be Yes and a student number to be present.', 'Results already suggested as fuzzy matches are managed on the Test Results view under Needs Review and do not appear as link candidates here.', 'Linking or unlinking changes which applicant a result belongs to; it does not move the submission between stages.']
  },
  gpa: {
    title: 'GPA Records',
    purpose: 'Review every submission’s final GPA, source, enrollment evidence, current stage, and missing GPA information.',
    tasks: ['Filter submissions by cycle, GPA status, or final GPA source.', 'Search by applicant name, DPSCD student number, or integer Submission ID.', 'Expand a row to compare GPA Recording, Partial GPA, DPSCD/PowerSchool, and Opt-In data.', 'Review duplicate mapped student numbers to identify submissions that may refer to the same student.', 'Upload Opt-In school Excel files, inspect matched applicants and warnings, and confirm the import.', 'Check the status and summary of the latest DPSCD import.'],
    gettingStarted: 'Select a cycle, then use GPA Status or Final GPA Source to focus the list. Expand a row when staff need to see every source available for that student.',
    important: ['Final GPA comes from the stored completion refresh and follows the configured source precedence.', 'The duplicate student-number table appears while viewing DPSCD / PowerSchool records and covers the entire selected cycle regardless of pagination.', 'Opt-In files are matched using Submission IDs. Only non-withdrawn submissions represented in the files are updated, and stale GPA records for withdrawn submissions are cleared on import.', 'Missing Opt-In labels, invalid grades, unmatched rows, and enrollment warnings need attention. A preview does not mean every row will be imported successfully.', 'This page uploads Opt-In files; the DPSCD section reports the latest DPSCD/PowerSchool import rather than providing a DPSCD upload control.']
  },
  gpaDocuments: {
    title: 'GPA Documents',
    purpose: 'Estimate whether uploaded academic documents contain enough grade coverage for later GPA calculation, so staff can prioritize submissions needing attention.',
    tasks: ['Filter by Document Errors, Incomplete, or Ready for Calculation.', 'Check student-name matching, school-name presence, legibility, and school-year coverage.', 'Review which files support each expected school year and how much annual grade coverage they contain.', 'View original files, save advisory notes, or retry extraction.'],
    gettingStarted: 'Select a cycle, process eligible candidates, and review Document Errors first. Notes and retry never change the official GPA.',
    important: ['All findings are advisory: they never calculate GPA or write GPA records, status, scores, bonuses, labels, routing, or internal forms.', 'Ready for Calculation means at least 1.5 school years of coverage were detected and no document errors were found; it is not proof of document validity.', 'Coverage can come from annual, semester, trimester, or quarter systems. The current school-year target defaults to the first quarter.', 'Document errors include unreadable files, extraction failures, missing or mismatched student names, and missing school names.', 'Processing is limited to the configured application upload fields and label scope.']
  },
  cycles: {
    title: 'Cycles',
    purpose: 'Organize admissions work into separate periods so that each year’s applications and processing can be managed together.',
    tasks: ['See existing cycles and which one is active.', 'Create a new cycle or edit an existing cycle’s name, year, dates, and active setting.', 'Clone a cycle as a starting point for another admissions period.', 'Delete a cycle when appropriate.'],
    gettingStarted: 'Check whether the admissions period already exists. Use New cycle for a fresh setup, or Clone to reuse an existing setup and enter the new cycle’s details.',
    important: ['The active cycle is used as the initial selection on many pages. Always verify the selected cycle before running work.', 'Cloning is a setup shortcut, not a fresh download of current Submittable information. Review the new cycle’s configuration before using it.', 'Treat deletion carefully and read the confirmation before proceeding.']
  },
  cycleNew: {
    title: 'New Cycle',
    purpose: 'Create a separate admissions period for a new year or intake.',
    tasks: ['Enter the year and a recognizable cycle name.', 'Set the cycle dates and choose whether this should be the active cycle.', 'Save the new cycle or cancel without creating it.'],
    gettingStarted: 'Enter a year and name that staff can distinguish from existing cycles. Check the dates and active setting, then create the cycle.',
    important: ['Creating a cycle does not by itself bring in submissions or configure all of its applications. Continue with Applications and Mappings before processing data.', 'Choose the active setting intentionally, since many pages initially select the active cycle.']
  },
  cycleEdit: {
    title: 'Edit Cycle',
    purpose: 'Update the identifying details and dates for an existing admissions period.',
    tasks: ['Change the cycle’s year, name, start date, or end date.', 'Make this the active cycle.', 'Save changes, cancel, or delete the cycle.'],
    gettingStarted: 'Check that you opened the intended cycle, adjust its details, and use Save changes to keep them.',
    important: ['These are cycle-wide settings. Application-specific admission rounds are configured on the application settings page instead.', 'Changing these details does not run data processing or move submissions in Submittable. Review the confirmation carefully before deleting a cycle.']
  },
  applications: {
    title: 'Applications & Review Stages',
    purpose: 'Connect Submittable projects to the applications used in an admission cycle and describe how their review stages fit into the admissions process.',
    tasks: ['Choose a cycle and see its configured applications.', 'Use Map project to connect an available Submittable project, name the application, and choose its type and active setting.', 'Edit application and review-stage settings, or use a built-in template as a starting point.', 'Open an application’s detailed settings to work on its routing rules and admission rounds.'],
    gettingStarted: 'Select a cycle and map the appropriate Submittable projects. If a project or stage is missing, run Metadata sync from Jobs, then return here.',
    important: ['Saving configuration here does not execute routing or change Submittable submissions.', 'Templates provide a starting point. Review all stage and field choices rather than assuming they fit your application.', 'Application setup and form-field mapping are different steps; use Mappings to tell the system how to interpret individual form answers.']
  },
  applicationDetail: {
    title: 'Application Settings',
    purpose: 'Define the review process for one application, including its admission rounds and the rules that determine how submissions move through stages.',
    tasks: ['Edit stage routing rules, required reviews, status labels, outcomes, and actions taken when entering or leaving a stage.', 'Use a built-in template or copy selected rules from another stage, then review any warnings.', 'Add and edit this application’s admission rounds, including names, dates, and active settings.', 'Save application settings, check whether draft changes have saved, discard the draft, or publish routing.'],
    gettingStarted: 'Select a stage to configure. Make changes in the draft and check the save status and warnings. Publish only when the rules are ready to be used, then go to Routing to preview their effect.',
    important: ['A draft is a working copy. Published routing is the version used when routing is run.', 'Publishing makes rules available for use; it does not itself execute routing or move submissions. Save settings is separate from publishing the routing draft.', 'Copied rules and templates may refer to fields that do not exist on the destination form. Resolve warnings before relying on them.']
  },
  mappings: {
    title: 'Form Field Mappings',
    purpose: 'Tell the system which questions on each application or review form contain the information it needs, even when different forms use different wording.',
    tasks: ['Choose a cycle and inspect its application and review forms.', 'See whether each form is fully mapped, partly mapped, or not mapped.', 'Open a form and connect its questions to the standard fields used by this system, then save the mapping.'],
    gettingStarted: 'Configure applications first. Select the cycle, open a form with missing mappings, and match each relevant question to the appropriate standard field.',
    important: ['Mapping describes how to interpret answers; it does not rewrite the original questions or applicants’ answers in Submittable.', 'After changing mappings, use Form response mapping on Jobs to prepare the stored answers again. Incorrect mappings can affect validation, scores, messages, and routing.']
  },
  templates: {
    title: 'Message Templates',
    purpose: 'Create reusable email messages for routing actions that open a submission for editing, so applicants receive clear and personalized instructions.',
    tasks: ['Create, edit, or delete templates with a name, description, subject, and message body.', 'Write visually or use the HTML view, and insert personalized values from submission or review answers.', 'Insert computed links and deadlines or use response libraries to turn selected answers into clear instructions.', 'Preview a message using a submission and send a test message to check the result.'],
    gettingStarted: 'Create or select a template, write the message, and insert personalized values using the available controls. Preview with a suitable submission and resolve missing-value warnings before using it in routing.',
    important: ['Saving a template does not send a message to applicants. Send test message does send an email to the test recipient you specify.', 'Check the subject, recipient, links, dates, and unresolved fields carefully. An example preview may not represent every applicant’s answers.', 'Changes to a reusable template can affect routing actions that use it.']
  },
  responseLibraries: {
    title: 'Response Libraries',
    purpose: 'Turn selected form answers into reusable, reader-friendly wording for message templates, such as turning a checklist of missing items into instructions for an applicant.',
    tasks: ['Create a library with a name, a unique reference key, and an optional description.', 'Add entries that pair an exact answer option with the text that should appear in a message.', 'Import options from a form field, then edit their replacement wording.', 'Save changes or delete a library, and reference it from a message template.'],
    gettingStarted: 'Create a library and add or import the answer options you want to translate. Write the message text for each option, save the library, and test it through a template preview.',
    important: ['Option labels must match the stored answers. Options without a matching entry are left out of the message.', 'Imported replacement text starts as the original option label; edit it into useful instructions before use.', 'A library does not change form answers or send messages by itself. Changes can affect every template that uses that library.']
  },
  routing: {
    title: 'Routing Preview',
    purpose: 'Check what the published review rules would do, then deliberately run them to move submissions and apply the configured actions.',
    tasks: ['Choose a cycle and optionally narrow the selection by application, label, or current stage.', 'Refresh the persisted review ledger and configured GPA status labels.', 'Preview a limited sample and inspect proposed stages, labels, and explanations.', 'Queue a dry run for a limited selection or all matching submissions, then execute routing after checking the confirmation.'],
    gettingStarted: 'Publish the intended rules from the application settings first. The numbered actions show the recommended order: refresh, preview, dry run, then execute.',
    important: ['The refresh job writes local review ledgers and synchronizes configured GPA status labels; routing preview itself is read-only.', 'Preview is read-only and covers at most 500 submissions, not necessarily the whole application. Choose All matching submissions with a dry run to evaluate the full selection without writes to Submittable.', 'Live routing can write to Submittable, including moving stages and applying configured labels or messages. Check the scope and dry-run setting carefully.', 'Execution runs as a background job. Follow its progress and result on Jobs; a preview is not confirmation that a live run has completed.']
  },
  scoring: {
    title: 'Scoring Preview',
    purpose: 'Check what the score compilation would compute for an application using live data, before running it for real.',
    tasks: ['Choose a cycle and application, then run the preview.', 'Review readiness flags (HSPT, GPA, Essay), resolved GPA details, exam and essay scores, bonuses, both totals, and percentile ranks.', 'Search the results table to spot-check individual applicants.'],
    gettingStarted: 'Enable scoring and map the internal form on the application’s Scoring tab first. Then select the cycle and application here and run the preview.',
    important: ['The preview is read-only — nothing is written to the database, Submittable, or internal forms.', 'Decision-based applications propose the highest-ranked school accepted by its designated primary reviewer and retain every waitlist. Supporting scores and routing completion are informational, not placement ranking inputs.', 'Proposals are not finalized seats. Refresh extraction/mapping and preview or recompile after reviews, school aliases, authority, or configuration change. Routing outcomes remain separate.', 'When results look right, run Score compilation on the Jobs page to persist the snapshot and sync configured supporting internal fields. Decisions and proposals are not written back.']
  },
  login: {
    title: 'Sign In',
    purpose: 'Securely access the EHS Admissions workspace with your staff account.',
    tasks: ['Enter your account email address and password.', 'Sign in to open the admissions dashboard.', 'Correct your details and try again if the sign-in attempt is unsuccessful.'],
    gettingStarted: 'Use the email address and password supplied for your EHS Admissions account, then select Sign in.',
    important: ['This page does not create accounts or reset passwords. If you need access or cannot sign in, contact the person who manages staff access.', 'Keep your password private and sign out from the account menu when you finish using a shared computer.']
  },
  forgotPassword: {
    title: 'Reset Password',
    purpose: 'Request a password reset for a staff account that can no longer sign in.',
    tasks: ['Enter the email address on the account.', 'Submit the request to flag the account for a site administrator.', 'Wait for an administrator to send you a reset link.'],
    gettingStarted: 'Enter the email address used for the EHS Admissions account and select Request reset.',
    important: ['Reset links are sent manually by a site administrator; no email is sent automatically.', 'Submitting the form does not reveal whether an account exists for the address entered.']
  },
  acceptInvite: {
    title: 'Accept Invitation',
    purpose: 'Activate a new staff account from an invitation link.',
    tasks: ['Open the invitation link supplied by a site administrator.', 'Choose a password for the account.', 'Sign in after the account is created.'],
    gettingStarted: 'Use the full invitation link, then set a password that meets the requirements shown on the page.',
    important: ['Invitation links expire; if yours no longer works, ask a site administrator for a new one.', 'Accounts are only created through invitations — there is no self-service signup.']
  },
  resetPassword: {
    title: 'Reset Password',
    purpose: 'Choose a new password from a reset link provided by a site administrator.',
    tasks: ['Open the reset link supplied by an administrator.', 'Enter and confirm a new password.', 'Sign in with the new password.'],
    gettingStarted: 'Use the full reset link, then set a new password that meets the requirements shown on the page.',
    important: ['Reset links expire and can only be used once.', 'If the link no longer works, request a new reset from the sign-in page.']
  },
  examScheduling: {
    title: 'Exam Scheduling',
    purpose: 'Group applicants by their HSPT test-date label, assign arrival-time and entrance groups, label them in Submittable, and send a scheduling message.',
    tasks: ['Review how many applicants carry each HSPT test-date label.', 'Set minimum and maximum group sizes and choose the message template and special-case labels.', 'Pick a test date and preview the schedule to see each group’s assigned count.', 'Send a test message for any group to the configured test submission to check merge fields.', 'Finalize the schedule to apply labels and send messages as a background job.', 'Use Reschedule no-shows on a past test date to move everyone missing the “HSPT Taken” label to the next test date.'],
    gettingStarted: 'Select the cycle, confirm the group settings, then choose a test date and run Preview schedule. Send test messages before finalizing.',
    important: ['Applicants with an IEP or 504 label go to the Performing Arts 8:30 a.m. group unless their review says no accommodations are required; an incomplete IEP/504 review sends them to the 00-Red group instead.', 'MLL-labeled applicants go to the Performing Arts 8:30 a.m. group.', 'Submissions already carrying an Exam letter and color label keep their existing group. Overflow beyond all maximums goes to Exam H at 11:20 a.m.', 'Reschedule no-shows removes the old date label and applies the next date label plus “00-Reschedule Exam”. Rescheduled students are placed in Exam G (the last slot), spilling into Exam H when G is full; IEP/504 and MLL placement still takes precedence.', 'Finalizing writes labels in Submittable and sends real messages to applicants. Follow the job on the Jobs page.']
  },
  iepRostering: {
    title: 'IEP / 504 / MLL Rostering',
    purpose: 'Preview test-day accommodation subgroups and download editable student cards and detailed rosters from current synced review data.',
    tasks: ['Select a cycle and test day to review labeled students from 9th Grade and Current HS applications only.', 'Open a student’s name to view their Submittable submission. Check missing reviews, mappings, languages, and overlapping accommodation needs.', 'Download six-per-page Word cards, a landscape Word Grouped Roster with blank Proctor cells, or an Excel roster for the selected day.', 'Use Download Selected Day ZIP for both Word formats and Excel, or Download All Days ZIP for both Word formats per day and a combined workbook.'],
    gettingStarted: 'Confirm IEP/504 and MLL labels in Exam Scheduling, refresh synced reviews and mappings, then select a test day here.',
    important: ['Suggested accommodation subgroups are separate from scheduling arrival groups; generation does not change labels, save room assignments, or send messages.', 'Legacy total subgroup limits are 7 for small-group-less-than-5 and 12 for small-group-less-than-10; staff must review suitability, especially overlapping IEP and language needs.', 'Incomplete reviews and no-accommodations students remain included. Unknown data is not treated as No; reviewed MLL language is used without silently substituting initial-form language.', 'Downloads regenerate from current synced data and are disclosure-audited. Keep these education records secure.']
  },
  reports: {
    title: 'Reports & Exports',
    purpose: 'View preconfigured reports for each application and download them as Excel files.',
    tasks: ['Select an admission cycle, then choose a report from the list of available application reports.', 'Search within the report table or download it as an Excel workbook.', 'Use the Application column link to open the original submission in Submittable.'],
    gettingStarted: 'Select a cycle; reports are offered automatically for each application that matches a configured report.',
    important: ['Reports are generated from synced data — refresh submissions, reviews, or GPA data first if results look stale.', 'The Current HS roster shows the requested admission period plus an adjusted value: applicants whose HSPT date falls after the mid-year cutoff are moved to Fall unless they are HSPT exempt.', 'Downloads are disclosure-audited; keep exported education records secure.']
  },
  users: {
    title: 'User Management',
    purpose: 'Manage staff access, shared schools, and Submittable school-representative associations.',
    tasks: ['Invite a new staff member by generating an invitation link and sending it to them manually.', 'Review pending invitations and revoke any that should no longer be usable.', 'Generate a password reset link for a user who requested one, and send it to them manually.', 'Disable an account or change a user\'s role when their access needs change.'],
    gettingStarted: 'Use the invite form to create an invitation link for a new user. Invited users are central office admins by default and can access everything except this page.',
    important: ['School representatives are Submittable identities, not site accounts. Affiliations do not grant access. Set a primary reviewer per school and cycle, with application overrides only when needed.', 'Invitation and reset links are shown once — copy them before leaving the page and deliver them through a trusted channel.', 'Only site admins can open this page. Keep at least one active site admin account at all times.']
  },
  bulkLabels: {
    title: 'Bulk Labels',
    purpose: 'Apply or remove one or more Submittable labels on a list of submissions at once, without routing or opening each record.',
    tasks: ['Paste submission IDs — numeric submission numbers or Submittable submission UUIDs, separated by lines, commas, or spaces.', 'Choose Add labels or Remove labels, select one or more labels, then queue a background job that updates them in Submittable.', 'Review the job result on the Jobs page and any IDs reported as unresolvable or failed.'],
    gettingStarted: 'Paste the list of submission IDs, pick the action and labels, and confirm. The page reports how many IDs were resolved and lists any that could not be matched.',
    important: ['Adding or removing labels writes to Submittable when the queued job runs; there is no undo.', 'IDs that cannot be resolved are skipped, and labels Submittable does not confirm are reported per label in the job result.', 'Removals run one request per submission per label, so large lists take longer than additions.']
  }
} satisfies Record<string, PageHelpContent>

export type PageHelpKey = keyof typeof pageHelp
