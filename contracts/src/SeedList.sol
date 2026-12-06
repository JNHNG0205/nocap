// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Governed} from "./governance/Governed.sol";

/// @notice On-chain anchor for the auditor's seed list (TRD 6.4). Only the governed account updates it (TRD 9.2–9.3).
/// The list itself lives in config/ and IPFS; this stores its hash and a version counter.
contract SeedList is Governed {
    bytes32 public seedListHash;
    uint64 public version;

    event SeedListUpdated(uint64 indexed version, bytes32 previousHash, bytes32 newHash);

    error ZeroHash();

    constructor(address governance_) Governed(governance_) {}

    function update(bytes32 newHash) external onlyGovernance {
        if (newHash == bytes32(0)) revert ZeroHash();
        emit SeedListUpdated(++version, seedListHash, newHash);
        seedListHash = newHash;
    }
}
