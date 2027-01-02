# Ideas board

## Requirements

### Requirement: Start an idea once

Nightshift SHALL start at most one run for each press of Start or Queue, and none while a run for that idea is active. Only the user's page, or an agent that the user asks in a conversation, can start or queue an idea. The run SHALL get the idea's current words, number and rating, and only the access its routine has.

#### Scenario: Pressed twice

- **WHEN** the user presses Start twice, or on two pages
- **THEN** one run starts and both presses lead to it

#### Scenario: The idea isn't open

- **WHEN** an idea is suggested, taken, done or dropped
- **THEN** nothing starts for it, and it isn't in the queue

#### Scenario: Another agent wants it meanwhile

- **WHEN** a run that the user started for an idea is active and another run tries to take the idea
- **THEN** Nightshift refuses that

### Requirement: Queue ideas for a busy routine

Nightshift SHALL save queued ideas and start them once their routine is free, one at a time for each routine, in the board's order. They SHALL wait while everything is paused and while an update is being tested or installed.

#### Scenario: Restart

- **WHEN** Nightshift restarts with an idea in the queue
- **THEN** the idea is still queued and starts once

#### Scenario: The routine can't do it

- **WHEN** the routine is deleted, turned off, paused after failures, not approved or doesn't see the board
- **THEN** the idea stays queued and its card says why

#### Scenario: An agent starts the same routine

- **WHEN** an agent asks for a routine that the user queued an idea for
- **THEN** it hears that the routine is already running or about to, and a run that was queued before keeps its place

#### Scenario: The run didn't finish the idea

- **WHEN** the run for an idea ends and the idea isn't done
- **THEN** the card says how it ended and links to it, and it isn't started again by itself

### Requirement: Keep the user's order

Nightshift SHALL save an order of open ideas that only the user changes, on the page or by asking an agent in a conversation. New, approved and reopened ideas go to the end. Editing and rating don't move an idea, and one that's given back keeps its place. Agents and Discord SHALL see open ideas in that order.

### Requirement: Ideas that need others first

An idea SHALL be able to need up to 10 other ideas. Until all of them are done, no routine can take it, no run starts for it, and its card and the agents' list name what it needs. Only the user sets this, on the page or by asking an agent in a conversation. A routine can include it in an idea that it suggests, which the user approves.

#### Scenario: Started too early

- **WHEN** the user starts or queues an idea that needs one that isn't done
- **THEN** it stays in the queue, ideas and agents' starts behind it go first, and it starts by itself once the last one it needs is done

#### Scenario: One it needs is dropped or deleted

- **WHEN** an idea that another one needs is dropped
- **THEN** the other one keeps waiting and says so
- **WHEN** it's deleted
- **THEN** it doesn't count any more

#### Scenario: Going round in a circle

- **WHEN** an idea would need itself, directly or through others
- **THEN** Nightshift refuses that, and nothing changes

### Requirement: Plan the board in a conversation

An agent with the ideas board SHALL be able to order, start, queue and unqueue open ideas and to set what an idea needs, but only in a run that answers a message of the user in a conversation in the app or on Discord. Each change SHALL be noted in the run's log with the order, queue or needs before and after.

#### Scenario: A new order

- **WHEN** the user asks for some ideas first
- **THEN** those go to the top in that order, and the rest keep theirs

#### Scenario: A wrong number

- **WHEN** a number in the list is unknown, doubled or not an open idea
- **THEN** the whole order stays as it was, and the error names that number

#### Scenario: Not a conversation

- **WHEN** a scheduled run, a run that an agent started, a subagent or a reply to a routine's report tries any of these
- **THEN** Nightshift refuses, and nothing changes

#### Scenario: A routine it may not start

- **WHEN** the run may neither start the idea's routine nor control Nightshift
- **THEN** it can order ideas, but not start or queue that one
