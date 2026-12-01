# Travel Records 

Travel records is designed to save pictures and notes during travel, organize them in photo albums and share them with friends or publicly.

While traveling the internet connection is not always available. Travel records can work in offline mode or with a bad internet connections, allowing to create albums, add picture description or just journal records offline and when internet available sync the data with the server. In case of a bad connection, the application can first synchronize text information and then downsized pictures, allows to share experience immediately and later sync up the picture in the high resolution.


# Project documentation
- Requirements: docs/requirements.md
- Architecture: docs/hld.md
- Component designs: docs/lld/ (not written yet)
- Acceptance criteria: docs/ear.md (not written yet)
- Decisions: docs/adr/
- When implementing, always read the relevant LLD and docs/ear.md first.
- When a design decision changes, update the relevant ADR/LLD in the same PR.

# Code
- `crates/`: the Rust workspace, with the Leptos PWA (`client`), the Lambda functions and `dev-server` (`server`), and the code they share (`shared`).
- `infra/`: the AWS CDK app. Its README covers first-time AWS setup.
- CLAUDE.md lists the commands to build, run and test everything.
