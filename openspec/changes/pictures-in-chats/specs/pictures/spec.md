# Pictures

## ADDED Requirements

### Requirement: Take only pictures, within limits

Nightshift SHALL take PNG, JPEG and WebP pictures, decide what kind a file is by its bytes, and limit the size of each and the number in a message. It SHALL NOT take SVG. A message SHALL NOT need words if it has a picture.

#### Scenario: Another file with a picture's name

- **WHEN** a file named `a.png` holds something else
- **THEN** it's refused with a reason, and nothing is kept

### Requirement: Keep them private and with their message

A picture SHALL be kept under a name that Nightshift makes up, and be given out only by its id, behind the same sign-in and origin checks as the rest of the page, with a fixed picture type. It SHALL last as long as the message it belongs to, including through a wait, a retry, a restart and a change of provider. Logs and reports SHALL NOT contain its data.

#### Scenario: Something the user never sent

- **WHEN** a picture was added and not sent for a day
- **THEN** it's deleted

#### Scenario: A deleted routine

- **WHEN** a routine has been gone for 30 days
- **THEN** its pictures are deleted, and not before, because it could be put back

### Requirement: Get them to the model, or say so

A model that takes pictures in a message SHALL get them there. On a provider that only takes them from tools, the agent SHALL be told to open them with one. If a model can't see a picture, or the agent didn't open it, the user SHALL be told under the picture. If it can't see it, the agent SHALL be told too.

#### Scenario: A provider that only takes words in a message

- **WHEN** a run on Antigravity gets a picture
- **THEN** its prompt names the picture and the tool, and the tool gives it the picture

#### Scenario: Another conversation's picture

- **WHEN** an agent asks for a picture that isn't from its conversation
- **THEN** it's refused

### Requirement: Attach only what may be read

An agent SHALL be able to attach a picture file only if the routine's rules let it read the file that the path really leads to, or if it's a screenshot of the same run. A rule that asks SHALL ask. The file SHALL be copied, and each run SHALL have a limit.

#### Scenario: A link to a folder that the rules refuse

- **WHEN** the path leads through a link to such a folder, also if the link changed after it was checked
- **THEN** nothing is attached

#### Scenario: A screenshot of another run

- **WHEN** an agent tries to attach one
- **THEN** it's refused

### Requirement: Show them where the message is

Conversations and run pages SHALL show pictures with a text that describes them, and open them larger with a way to save them. This SHALL work with the keyboard and at 390 pixels.

#### Scenario: Looking at one with the keyboard

- **WHEN** the user opens a picture with Enter and closes it with Esc
- **THEN** the focus is back on that picture
