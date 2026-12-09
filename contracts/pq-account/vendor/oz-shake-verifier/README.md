# OpenZeppelin SHAKE verifier

The files under `src/falcon_512/` are copied verbatim from
`packages/account/src/falcon_512/` at [OpenZeppelin Cairo Contracts commit bba6a71](https://github.com/OpenZeppelin/cairo-contracts/tree/bba6a71b15b2cd9b9a215b145aa49af8a6043a45/packages/account/src/falcon_512).
The local module root exposes the hinted SHAKE verifier without the standalone account component. This keeps Bramble’s OpenZeppelin 3.0 account dependencies and upgrade storage intact.
