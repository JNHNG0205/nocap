// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Base for contracts whose sensitive actions run only through the governed account (TRD 3, spec §6.1).
abstract contract Governed {
    address public governance;

    event GovernanceChanged(address indexed previous, address indexed next);

    error NotGovernance(address caller);
    error ZeroGovernance();

    constructor(address governance_) {
        if (governance_ == address(0)) revert ZeroGovernance();
        governance = governance_;
        emit GovernanceChanged(address(0), governance_);
    }

    modifier onlyGovernance() {
        if (msg.sender != governance) revert NotGovernance(msg.sender);
        _;
    }

    function setGovernance(address next) external onlyGovernance {
        if (next == address(0)) revert ZeroGovernance();
        emit GovernanceChanged(governance, next);
        governance = next;
    }
}
