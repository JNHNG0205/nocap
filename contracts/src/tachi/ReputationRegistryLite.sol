// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IdentityRegistryLite} from "./IdentityRegistryLite.sol";

/// @notice Minimal ERC-8004 Reputation Registry for Tachi Signet only (see IdentityRegistryLite).
/// Same selectors and NewFeedback event as the official registry. Revocation, responses and
/// on-chain summaries are left out; the auditor computes weighted scores off-chain (TRD 8).
contract ReputationRegistryLite {
    struct Feedback {
        int128 value;
        uint8 valueDecimals;
        string tag1;
        string tag2;
    }

    IdentityRegistryLite private immutable identity;

    mapping(uint256 => mapping(address => mapping(uint64 => Feedback))) private feedback;
    mapping(uint256 => mapping(address => uint64)) private lastIndex;
    mapping(uint256 => address[]) private clients;

    event NewFeedback(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        int128 value,
        uint8 valueDecimals,
        string indexed indexedTag1,
        string tag1,
        string tag2,
        string endpoint,
        string feedbackURI,
        bytes32 feedbackHash
    );

    error SelfFeedback();
    error BadIndex();

    constructor(address identityRegistry) {
        identity = IdentityRegistryLite(identityRegistry);
    }

    function getIdentityRegistry() external view returns (address) {
        return address(identity);
    }

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external {
        // Reverts with UnknownAgent for a missing agent.
        if (identity.isAuthorizedOrOwner(msg.sender, agentId)) revert SelfFeedback();

        uint64 index = ++lastIndex[agentId][msg.sender];
        if (index == 1) clients[agentId].push(msg.sender);
        feedback[agentId][msg.sender][index] = Feedback(value, valueDecimals, tag1, tag2);

        emit NewFeedback(
            agentId, msg.sender, index, value, valueDecimals, tag1, tag1, tag2, endpoint, feedbackURI, feedbackHash
        );
    }

    function getLastIndex(uint256 agentId, address clientAddress) external view returns (uint64) {
        return lastIndex[agentId][clientAddress];
    }

    function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex)
        external
        view
        returns (int128 value, uint8 valueDecimals, string memory tag1, string memory tag2, bool isRevoked)
    {
        if (feedbackIndex == 0 || feedbackIndex > lastIndex[agentId][clientAddress]) revert BadIndex();
        Feedback storage f = feedback[agentId][clientAddress][feedbackIndex];
        return (f.value, f.valueDecimals, f.tag1, f.tag2, false);
    }

    function getClients(uint256 agentId) external view returns (address[] memory) {
        return clients[agentId];
    }
}
