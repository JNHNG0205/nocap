// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Governed} from "./governance/Governed.sol";

/// @notice Governance overrides of a job's feedback outcome (TRD 3.6, 8, 9.2–9.3).
/// A record only: it holds and moves no funds. Escrow verdicts stay final for funds (invariant 2).
/// The function is `overrideOutcome` because `override` is a reserved Solidity keyword.
contract Feedback is Governed {
    struct Override {
        uint8 outcome; // 1 = Completed, 2 = Rejected
        uint64 overriddenAt;
    }

    /// jobIds are unique only within one Escrow, so each Feedback is bound to the Escrow whose jobs it records.
    address public immutable escrow;

    mapping(uint256 => Override) public overrides;

    event FeedbackOverridden(uint256 indexed jobId, uint8 outcome);

    error BadOutcome(uint8 outcome);
    error ZeroEscrow();

    constructor(address governance_, address escrow_) Governed(governance_) {
        if (escrow_ == address(0)) revert ZeroEscrow();
        escrow = escrow_;
    }

    function overrideOutcome(uint256 jobId, uint8 outcome) external onlyGovernance {
        if (outcome != 1 && outcome != 2) revert BadOutcome(outcome);
        overrides[jobId] = Override(outcome, uint64(block.timestamp));
        emit FeedbackOverridden(jobId, outcome);
    }
}
