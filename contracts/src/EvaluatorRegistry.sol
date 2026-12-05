// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Approved evaluator list (TRD 5.4, 9.3). Writable only by the governance account.
/// On Sepolia `governance` is the Bloxchain account, reached by one handover from an interim deployer.
/// On Tachi Signet governance is 0x0, so the list is fixed at deployment (TRD 2.1).
contract EvaluatorRegistry {
    address public governance;
    bool public handedOver;

    address[] private evaluators;
    mapping(address => uint256) private indexPlusOne;

    event EvaluatorAdded(address indexed evaluator);
    event EvaluatorRemoved(address indexed evaluator);
    event GovernanceHandedOver(address indexed from, address indexed to);

    error NotGovernance();
    error AlreadyApproved();
    error NotApproved();
    error AlreadyHandedOver();
    error ZeroAddress();

    constructor(address governance_, address[] memory initial) {
        governance = governance_;
        for (uint256 i; i < initial.length; ++i) {
            _add(initial[i]);
        }
    }

    function add(address evaluator) external {
        if (msg.sender != governance) revert NotGovernance();
        _add(evaluator);
    }

    function remove(address evaluator) external {
        if (msg.sender != governance) revert NotGovernance();
        uint256 idx = indexPlusOne[evaluator];
        if (idx == 0) revert NotApproved();

        address last = evaluators[evaluators.length - 1];
        evaluators[idx - 1] = last;
        indexPlusOne[last] = idx;
        evaluators.pop();
        delete indexPlusOne[evaluator];
        emit EvaluatorRemoved(evaluator);
    }

    /// One-time handover from the interim deployer to the Bloxchain governed account. Never callable again.
    function handOverGovernance(address next) external {
        if (msg.sender != governance) revert NotGovernance();
        if (handedOver) revert AlreadyHandedOver();
        if (next == address(0)) revert ZeroAddress();
        handedOver = true;
        emit GovernanceHandedOver(governance, next);
        governance = next;
    }

    function isApproved(address evaluator) external view returns (bool) {
        return indexPlusOne[evaluator] != 0;
    }

    function count() external view returns (uint256) {
        return evaluators.length;
    }

    function evaluatorAt(uint256 index) external view returns (address) {
        return evaluators[index];
    }

    function _add(address evaluator) private {
        if (indexPlusOne[evaluator] != 0) revert AlreadyApproved();
        evaluators.push(evaluator);
        indexPlusOne[evaluator] = evaluators.length;
        emit EvaluatorAdded(evaluator);
    }
}
