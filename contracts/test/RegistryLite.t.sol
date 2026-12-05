// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IdentityRegistryLite} from "../src/tachi/IdentityRegistryLite.sol";
import {ReputationRegistryLite} from "../src/tachi/ReputationRegistryLite.sol";
import {IdentityRegistryUpgradeable} from "erc8004/IdentityRegistryUpgradeable.sol";
import {ReputationRegistryUpgradeable} from "erc8004/ReputationRegistryUpgradeable.sol";

contract RegistryLiteTest is Test {
    IdentityRegistryLite identity;
    ReputationRegistryLite reputation;
    address agentOwner = makeAddr("agentOwner");
    address client = makeAddr("client");

    function setUp() public {
        identity = new IdentityRegistryLite();
        reputation = new ReputationRegistryLite(address(identity));
    }

    function _metadata() internal pure returns (IdentityRegistryLite.MetadataEntry[] memory m) {
        m = new IdentityRegistryLite.MetadataEntry[](1);
        m[0] = IdentityRegistryLite.MetadataEntry("capabilities", bytes("weather,forecast"));
    }

    function _register() internal returns (uint256 agentId) {
        vm.prank(agentOwner);
        agentId = identity.register("ipfs://weatherbot", _metadata());
    }

    // ---------- parity with the official ERC-8004 contracts ----------

    function test_functionSelectorsMatchOfficial() public pure {
        assertEq(
            IdentityRegistryLite.register.selector, bytes4(keccak256("register(string,(string,bytes)[])"))
        );
        assertEq(IdentityRegistryLite.getMetadata.selector, IdentityRegistryUpgradeable.getMetadata.selector);
        assertEq(IdentityRegistryLite.setMetadata.selector, IdentityRegistryUpgradeable.setMetadata.selector);
        assertEq(
            IdentityRegistryLite.isAuthorizedOrOwner.selector, IdentityRegistryUpgradeable.isAuthorizedOrOwner.selector
        );
        assertEq(IdentityRegistryLite.ownerOf.selector, bytes4(keccak256("ownerOf(uint256)"))); // ERC-721
        assertEq(IdentityRegistryLite.tokenURI.selector, bytes4(keccak256("tokenURI(uint256)"))); // ERC-721
        assertEq(ReputationRegistryLite.giveFeedback.selector, ReputationRegistryUpgradeable.giveFeedback.selector);
        assertEq(ReputationRegistryLite.readFeedback.selector, ReputationRegistryUpgradeable.readFeedback.selector);
        assertEq(ReputationRegistryLite.getLastIndex.selector, ReputationRegistryUpgradeable.getLastIndex.selector);
        assertEq(ReputationRegistryLite.getClients.selector, ReputationRegistryUpgradeable.getClients.selector);
        assertEq(
            ReputationRegistryLite.getIdentityRegistry.selector,
            ReputationRegistryUpgradeable.getIdentityRegistry.selector
        );
    }

    function test_eventSignaturesMatchOfficial() public pure {
        assertEq(IdentityRegistryLite.Registered.selector, IdentityRegistryUpgradeable.Registered.selector);
        assertEq(IdentityRegistryLite.MetadataSet.selector, IdentityRegistryUpgradeable.MetadataSet.selector);
        assertEq(ReputationRegistryLite.NewFeedback.selector, ReputationRegistryUpgradeable.NewFeedback.selector);
    }

    // ---------- identity ----------

    function test_register_assignsOwnerUriAndMetadata() public {
        vm.expectEmit(address(identity));
        emit IdentityRegistryLite.Registered(0, "ipfs://weatherbot", agentOwner);
        vm.expectEmit(address(identity));
        emit IdentityRegistryLite.MetadataSet(0, "agentWallet", "agentWallet", abi.encodePacked(agentOwner));
        vm.expectEmit(address(identity));
        emit IdentityRegistryLite.MetadataSet(0, "capabilities", "capabilities", bytes("weather,forecast"));
        uint256 agentId = _register();

        assertEq(agentId, 0, "ids start at 0 like the official registry");
        assertEq(identity.ownerOf(agentId), agentOwner);
        assertEq(identity.tokenURI(agentId), "ipfs://weatherbot");
        assertEq(identity.getMetadata(agentId, "capabilities"), bytes("weather,forecast"));
        assertEq(identity.getMetadata(agentId, "agentWallet"), abi.encodePacked(agentOwner));
        assertEq(_register(), 1);
    }

    function test_register_rejectsReservedAgentWalletKey() public {
        IdentityRegistryLite.MetadataEntry[] memory m = new IdentityRegistryLite.MetadataEntry[](1);
        m[0] = IdentityRegistryLite.MetadataEntry("agentWallet", abi.encodePacked(client));
        vm.expectRevert(IdentityRegistryLite.ReservedKey.selector);
        identity.register("ipfs://x", m);
    }

    function test_setMetadata_ownerOnly() public {
        uint256 agentId = _register();
        vm.prank(agentOwner);
        identity.setMetadata(agentId, "capabilities", bytes("news"));
        assertEq(identity.getMetadata(agentId, "capabilities"), bytes("news"));

        vm.prank(client);
        vm.expectRevert(IdentityRegistryLite.NotOwner.selector);
        identity.setMetadata(agentId, "capabilities", bytes("spam"));
    }

    function test_ownerOf_revertsForUnknownAgent() public {
        vm.expectRevert(IdentityRegistryLite.UnknownAgent.selector);
        identity.ownerOf(42);
    }

    // ---------- reputation ----------

    function test_giveFeedback_thirdPartyIsStoredAndEmitted() public {
        uint256 agentId = _register();
        vm.expectEmit(address(reputation));
        emit ReputationRegistryLite.NewFeedback(
            agentId, client, 1, 100, 0, "completed", "completed", "job-1", "", "ipfs://r", bytes32(uint256(7))
        );
        vm.prank(client);
        reputation.giveFeedback(agentId, 100, 0, "completed", "job-1", "", "ipfs://r", bytes32(uint256(7)));

        assertEq(reputation.getLastIndex(agentId, client), 1);
        (int128 value, uint8 decimals, string memory tag1, string memory tag2, bool revoked) =
            reputation.readFeedback(agentId, client, 1);
        assertEq(value, 100);
        assertEq(decimals, 0);
        assertEq(tag1, "completed");
        assertEq(tag2, "job-1");
        assertFalse(revoked);
        assertEq(reputation.getClients(agentId).length, 1);
    }

    function test_giveFeedback_ownerCannotRateSelf() public {
        uint256 agentId = _register();
        vm.prank(agentOwner);
        vm.expectRevert(ReputationRegistryLite.SelfFeedback.selector);
        reputation.giveFeedback(agentId, 100, 0, "completed", "job-1", "", "", bytes32(0));
    }

    function test_giveFeedback_revertsForUnknownAgent() public {
        vm.prank(client);
        vm.expectRevert(IdentityRegistryLite.UnknownAgent.selector);
        reputation.giveFeedback(42, 100, 0, "completed", "job-1", "", "", bytes32(0));
    }

    function test_readFeedback_revertsOutOfBounds() public {
        uint256 agentId = _register();
        vm.expectRevert(ReputationRegistryLite.BadIndex.selector);
        reputation.readFeedback(agentId, client, 1);
    }
}
